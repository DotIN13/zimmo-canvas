// The Codex runtime: OpenAI's Codex, driven for the core (spec E.2) through `codex app-server`,
// the JSON-RPC protocol Codex's own IDE extension and desktop app speak over stdio. One app-server
// per sidecar process, shared by every agent in it (the module is `shared`: the core runs the agents of
// one account under one set of sandbox rules in one process); one Codex thread per conversation, and
// each ZimmoCanvas turn is one Codex turn. Everything that differs between agents goes with the thread
// or the turn, never the process: the tools key, servers, sandbox profile, skills, working folder,
// model, thinking level and approval policy. Codex's notifications and requests are handed to the
// agent whose thread they name.
//
// Why the app-server and not @openai/codex-sdk: the SDK wraps `codex exec`, which cannot ask the
// person anything (no approvals), cannot steer, interrupt, fork or roll back a thread, and does not
// list models. The app-server does all of that, and streams every item as it happens.
//
// What it maps:
//   - Codex's items (agent messages, shell commands, file changes, MCP tool calls, web searches)
//     become E.2's events: message, tool.call, tool.result, file.changed.
//   - Codex's requests to its client (may this command run, may this file change, a question for
//     the person, an MCP server's prompt) become asks; a stop withdraws them and interrupts the turn.
//   - Codex's helper agents (sub-agents: the model's spawn_agent tool, on by default in 0.177 as the
//     `multi_agent` feature, used when the person asks for helpers or, at the "ultra" thinking level,
//     whenever the model sees fit) become E.2's helpers (`can.helpers`). Each runs in a thread of its
//     own whose parent is the agent's thread; it is announced by that thread starting and by the
//     parent's collabAgentToolCall and subAgentActivity items, its own items are its steps, tagged with
//     its id and the turn that started it, and its thread's turn ending (or the parent hearing it
//     ended) ends it, summed up by its last words. A helper may work on after the parent's turn ended.
//     Codex 0.177 continues the parent by itself only with the experimental `wake_on_agent_messages`
//     feature (off by default: a finished helper's result otherwise waits for the next turn); should
//     Codex start a turn on the agent's thread by itself, it is told as `begun` and run as any turn.
//   - Codex's own commands (`can.commands`): /compact (thread/compact/start), /review (review/start,
//     its findings the turn's closing message), and each skill the agent may use as /<skill>, which
//     Codex runs by name (a `skill` part of the turn's input). Codex also compacts by itself near the
//     end of its window; either way the page is told where, with the context before and after.
//   - Each turn's cost (`usage` with "cost"): the thread's running total in dollars, read with
//     account/usage/read when the turn ends; left out when Codex cannot say (a ChatGPT plan's credits).
//   - The model's to-do list (turn/plan/updated) as `todo` events, and its reply as it is written
//     (item/agentMessage/delta) as `delta` events, at most 20 a second.
//   - A model or thinking level changed during a turn reaches that turn too (turn/settings/update,
//     behind Codex's experimental `step_model_switching` feature, turned on in each thread's config);
//     a permission changed applies from the next turn, which is when Codex takes it.
//   - The deck's tools reach the model as an MCP server named "zimmo": the core's streamable-HTTP
//     endpoint, with the agent's own key as an Authorization header in its thread's config. Codex
//     opens one MCP connection a thread, so agents sharing an app-server never share a key; the key
//     is handed over the pipe and never written down (Codex keeps thread config out of its files).
//   - With the person's sandbox on (E.9), the folder rules become a Codex permission profile
//     (Seatbelt on macOS, Codex's own sandbox on Linux): reads of the home folder refused but the
//     listed folders, writes only in the deck, the write folders and the temporary ones, blocked
//     paths neither way. Nothing may ask to leave it: escalations are refused without asking.
//   - On an organisation's account whose rules do not let Codex go on without asking, an agent on
//     Auto has Codex's own Auto review decide in the person's place (`approvalsReviewer`), where the
//     rules allow that reviewer (rules.ts); a step it stops is said in words.
//   - An API key account's key comes in OPENAI_API_KEY; Codex reads it through a model provider of
//     ZimmoCanvas's own (Codex itself reads no key from the environment), so nothing is written to
//     the person's Codex login. With no key, the server's own Codex login is used.
//   - A ChatGPT account (Plus, Pro, Business, Enterprise) is signed in from ZimmoCanvas with Codex's
//     device code (`codex login --device-auth`) into a folder of the account's own, which the core
//     hands every agent of that account as CODEX_HOME. Codex keeps the sign-in there, so the
//     person's own ~/.codex is never read or written for it.
//
// Codex is installed by ZimmoCanvas into a folder of its own (installs.ts), on first use.
//
//   ZIMMO_CODEX_BIN   another program to run in place of `codex` (the suite's stand-in; a .mjs is run by Node)

import type { Json, Runtime, RuntimeModule, Wire } from "../contract.ts";
import { deltas } from "../deltas.ts";
import { isBare } from "../instructions.ts";
import { takeMarks } from "../marks.ts";
import { appServer, closeAll, INSTALL, leave, owners, type Peer, type Tenant, tenants } from "./app-server.ts";
import { costOf, defaultsOf, failureOf, helperNameOf, limitsOf, linesOf, modelsOf, reviewStopped, summaryOf, todoOf, todoOfText } from "./events.ts";
import { type Helper, helperThreads } from "./helpers.ts";
import { CAN, codexLimits, codexListed, codexModels, confinesOf } from "./listing.ts";
import { codexLogin } from "./login.ts";
import { approvalOf, inputOf, KEY, PROFILE, reviewerOf, rulesOf, sandboxModeOf, sandboxPolicyOf, threadParamsOf } from "./options.ts";
import { answerTo } from "./requests.ts";
import { type Allowed, allowedOf, ANYTHING, approvalWithin, sandboxWithin, tightened } from "./rules.ts";
import { activeOf, alive, newRun, type Running } from "./run.ts";
import { commandsOf, type SkillCommand, skillCommandsOf, slashOf } from "./skills.ts";

/** The longest a turn's end waits for Codex to say what the thread has cost. */
const COST_WAIT = 3000;

/** The longest a turn waits for Codex to finish one it outlived a stop with, before stopping it again, and again after. */
const IDLE_WAIT = 10_000;

/** How long a stopped turn is given to end by itself before it is ended here, in milliseconds; a test waits less. */
export const STOP_WAIT = { turn: 4000 };

export function codex(wire: Wire): Runtime {
	let options: Json = {};
	let peer: Peer | null = null;
	let thread: string | null = null;
	let closed = false;
	let running: Running | null = null;
	/** A start that failed, told as the first turn's error rather than as a runtime that never answers. */
	let startFailure: string | null = null;
	let contextMax: number | null = null;
	/** The models the account can use, as model/list said them; null until it has (or when it could not). */
	let listedModels: Json[] | null = null;
	/** The listing under way, which a turn waits for so it can name the default model and thinking level. */
	let listing: Promise<void> | null = null;
	/** Whether Codex is running a turn on this thread, as its own notifications say; a forced finish leaves it true. */
	let threadBusy = false;
	/** Codex's id of the last turn it started on this thread, to interrupt again should it outlive a stop. */
	let lastCodexTurn: string | null = null;
	/** Codex's ids of the turns that ended here, so what Codex still says of one is not taken for the next. */
	const pastTurns = new Set<string>();
	/** What is waiting for the thread to go idle. */
	const idleWaiters = new Set<() => void>();
	/** Codex's turn id for each of ZimmoCanvas's turns: where a rewind or a fork cuts; kept by the core between runs (marks). */
	const began = new Map<string, string>();
	/** Items started in this turn, by id: a file change's approval names its files from here. */
	const items = new Map<string, Json>();
	/** Asks waiting on the person, by the app-server's request id. */
	const asking = new Map<string, { withdraw(): void }>();
	/** What the thread was started with, for a copy of it to start with too. */
	let threadParams: Json = {};
	/** What the account's organisation allows, as Codex said when this agent began. */
	let allowed: Allowed = ANYTHING;
	/** The person has yet to be told what those rules change for this agent. */
	let tellRules = false;
	/** A turn Codex began on the thread by itself (a helper's result came back): told as `begun`. */
	let own: Running | null = null;
	/** How many turns Codex began by itself, for their ids. */
	let begunCount = 0;
	/** ZimmoCanvas's last turn, for a helper heard of between turns. */
	let lastTurn: string | null = null;
	/** Words for the person about how the thread was opened (a resume that failed), told in the next turn. */
	let pendingNote: string | null = null;
	/** Codex's root id of the last turn it started on this thread (a review's differs from the turn it runs). */
	let lastCodexRoot: string | null = null;
	/** How full the window was at the last figures, for a compaction's "before". */
	let contextUsed: number | null = null;
	/** A compaction told by Codex whose "after" waits for the next figures. */
	let compacting: { turn: string; before: number | null } | null = null;
	/** The skills this agent may run as commands, as last listed. */
	let skillCommands: SkillCommand[] = [];
	/** Whether Codex refused to say what the thread costs (no account to ask): not asked again. */
	let costRefused = false;

	const say = (line: Json) => wire.say(line);
	/** The reply's words as Codex writes them. */
	const words = deltas(say);
	const modelName = () => (options.model && options.model !== "default" ? String(options.model) : "default");

	/** The thread is idle again: whatever waits for it goes on. */
	function idle() {
		threadBusy = false;
		for (const then of [...idleWaiters]) then();
		idleWaiters.clear();
	}

	/** Waits until Codex has no turn running on the thread, at most `cap` ms; whether it went idle. */
	function untilIdle(cap: number): Promise<boolean> {
		if (!threadBusy) return Promise.resolve(true);
		return new Promise((resolve) => {
			const then = () => (clearTimeout(timer), resolve(true));
			const timer = setTimeout(() => (idleWaiters.delete(then), resolve(!threadBusy)), cap);
			idleWaiters.add(then);
		});
	}

	/** The turn helpers are told under when nothing more exact is known: the one running, else the last. */
	function turnNow(): string {
		if (alive(own)) return own.turn;
		if (alive(running)) return running.turn;
		return lastTurn ?? "";
	}

	/** The helpers Codex started for this agent. */
	const helpers = helperThreads({
		say,
		turn: turnNow,
		peer: () => peer,
		cwd: () => options.cwd ?? process.cwd(),
		// its questions and its steps reach this agent even when Codex told nothing of its thread starting
		follow: (id) => void (owners.has(id) || owners.set(id, tenant)),
	});

	/** Notes what the organisation's rules change of the agent's permission, once for each conversation and permission. */
	function noteRules() {
		if (!tellRules || isBare(options)) return;
		tellRules = false;
		const rules = rulesOf(options);
		const sandbox = rules ? null : sandboxModeOf(options.permission);
		const approval = approvalOf(options.permission, !!rules);
		// in ZimmoCanvas's sandbox nothing may leave it, asked or not
		const said = rules ? null : tightened({ sandbox, approval }, { sandbox: sandbox && sandboxWithin(sandbox, allowed), approval: approvalWithin(approval, allowed), reviewer: reviewerOf(options.permission, false, false, allowed) });
		if (said) pendingNote = [pendingNote, said].filter(Boolean).join(" ");
	}

	function sayNote() {
		const run = alive(own) ? own : running;
		if (!pendingNote || !run) return;
		say({ type: "event", turn: run.turn, kind: "status", data: { note: pendingNote } });
		pendingNote = null;
	}

	/** Codex began a turn on the thread by itself: told as `begun`, and run as any turn to its one done. */
	function beginOwn(codexTurn: string, inner?: string) {
		const run = newRun(`r-${Date.now().toString(36)}-${++begunCount}`);
		run.sent = true;
		run.know(codexTurn);
		if (inner && inner !== codexTurn) run.inner = inner;
		own = run;
		lastTurn = run.turn;
		began.set(run.turn, codexTurn);
		say({ type: "begun", turn: run.turn, why: helpers.cameBack() ? "A helper's result came back, and Codex went on with it" : "Codex went on by itself" });
		say({ type: "mark", turn: run.turn, message: codexTurn });
	}

	/** Codex shortened the conversation: told once the figures after it come, or at the turn's end without them. */
	function compacted(after: number | null) {
		if (!compacting) return;
		say({ type: "compacted", turn: compacting.turn, before: compacting.before, after });
		compacting = null;
	}

	/** What the thread has cost so far, in dollars; null when Codex cannot say, or not soon enough. */
	async function readCost(): Promise<number | null> {
		const mine = peer;
		if (!mine || !thread || costRefused) return null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), COST_WAIT)));
		try {
			const read = mine.call("account/usage/read", { threadId: thread }).then(costOf, (error) => {
				// asked once a session: with no account to ask (a server signed in no way that bills), it never will say
				costRefused = true;
				console.error(`Codex does not say what this thread costs: ${(error as Error)?.message ?? error}`);
				return null;
			});
			return await Promise.race([read, late]);
		} finally {
			clearTimeout(timer);
		}
	}

	/** Codex ended a turn: what it cost is read, then the turn ends with its one done. */
	async function closeTurn(run: Running) {
		if (run.closing || run.finished) return;
		run.closing = true;
		words.drop();
		const cost = await readCost();
		if (run.finished) return;
		if (cost !== null) {
			run.cost = cost;
			say({ type: "usage", turn: run.turn, tokens: run.tokens, cost, ...(run.context ? { context: run.context } : {}) });
		}
		finish(run);
	}

	/** Ends a turn with exactly one done. */
	function finish(run: Running) {
		if (run.finished) return;
		run.finished = true;
		words.drop();
		// a compaction whose figures never came is told without them
		compacted(null);
		if (running === run) running = null;
		if (own === run) own = null;
		if (run.codex) pastTurns.add(run.codex);
		else run.unknown(new Error("The turn ended before Codex started it"));
		items.clear();
		// a plan limit is told as one, not as an error, so the core can offer another account (3.20)
		if (run.limit && !run.stopping) say({ type: "limit", ...run.limit });
		say({
			type: "done",
			turn: run.turn,
			usage: { tokens: run.tokens, ms: Date.now() - run.started, ...(run.cost !== null ? { cost: run.cost } : {}), ...(run.context ? { context: run.context } : {}) },
			session: thread,
			...(run.stopping ? { stopped: true } : {}),
			...(!run.stopping && run.failed && !run.limit ? { error: run.failed } : {}),
		});
	}

	/**
	 * Asks the person and waits; a stop, or Codex taking the request back, withdraws it (answered null).
	 * A helper's question is asked under the turn that started the helper, naming it (`helper`).
	 */
	async function ask(id: Json, question: string, choices: string[], detail?: Json, helper?: Helper | null): Promise<Json> {
		const turn = helper ? helper.turn : alive(own) ? own.turn : (running?.turn ?? "");
		const handle = wire.ask(turn, question, choices, detail, helper ? { helper: helper.id } : undefined);
		asking.set(String(id), handle);
		try {
			return await handle.answer;
		} finally {
			asking.delete(String(id));
		}
	}

	/** Codex's requests to its client: a thread of a helper asks as that helper, under the turn that started it. */
	function request(method: string, params: Json, id: Json): Promise<Json> {
		const helper = params?.threadId && thread && String(params.threadId) !== thread ? helpers.working(String(params.threadId), { revive: true }) : null;
		return answerTo(method, params, {
			held: isBare(options) || !!rulesOf(options),
			item: (item) => (helper ? helpers.item(item) : items.get(item)),
			ask: (question, choices, detail) => ask(id, question, choices, detail, helper),
		});
	}

	/** Codex's notifications: the running turn's items and figures, and its helpers'. */
	function notified(method: string, params: Json) {
		if (method === "account/rateLimits/updated") {
			const now = alive(own) ? own : running;
			const limits = limitsOf(params.rateLimits);
			if (limits.length) say({ type: "usage", ...(now ? { turn: now.turn } : {}), limits });
			const out = limits.find((one) => one.status === "rejected");
			if (out && now) now.limit = { window: out.window, resets: out.resets };
			return;
		}
		// a request Codex took back, from this agent's thread or a helper's: the asks are keyed by request id alone
		if (method === "serverRequest/resolved") return asking.get(String(params.requestId))?.withdraw();
		// the skill files changed on disk: the commands are listed again
		if (method === "skills/changed") return void relistSkills();
		// a helper's thread started: its parent is this agent's thread, or one of its helpers'
		if (method === "thread/started") {
			const started = params.thread ?? {};
			if (!started.id || !started.parentThreadId || String(started.id) === thread) return;
			const parent = helpers.get(String(started.parentThreadId));
			helpers.working(String(started.id), { title: helperNameOf(started), rank: 1, ...(parent ? { turn: parent.turn } : {}) });
			return;
		}
		// any other thread this agent follows is a helper's (the app-server hands this agent only its own)
		if (params?.threadId && params.threadId !== thread) return helpers.heard(String(params.threadId), method, params);
		// whether Codex is running a turn here, followed even for a turn ZimmoCanvas already ended (a stop it outlived)
		if (method === "thread/status/changed") {
			if (params.status?.type === "active") threadBusy = true;
			else idle();
			return;
		}
		// a review runs as an inner turn whose rootTurnId is the turn review/start named, and Codex tells its
		// items and its end under that root; for any other turn the two are the same
		const root = method === "turn/started" && params.turn?.id ? String(params.turn.rootTurnId || params.turn.id) : null;
		const turnOf = params?.turnId ?? (root ?? (method.startsWith("turn/") ? params?.turn?.id : undefined));
		// what the thread says of its helpers (their start, task and end) is never a step of its own, and may come
		// between turns: Codex tells a helper's end under the turn that started it, after that turn ended
		const about = params?.item?.type;
		if ((method === "item/started" || method === "item/completed") && (about === "collabAgentToolCall" || about === "subAgentActivity")) {
			return helpers.told(method, params.item, (turnOf && [...began].find(([, codexTurn]) => codexTurn === String(turnOf))?.[0]) || turnNow());
		}
		// a turn Codex says it started is a turn it began by itself unless it is ZimmoCanvas's (sent, or one it outlived a stop with)
		if (root) {
			const ours = alive(running) && (running.codex === root || (!running.codex && running.sent));
			if (!ours && root !== lastCodexRoot && !pastTurns.has(root) && !(alive(own) && own.codex === root)) beginOwn(root, String(params.turn.id));
		}
		if (method === "turn/started") {
			threadBusy = true;
			if (params.turn?.id) lastCodexTurn = String(params.turn.id);
			if (root) lastCodexRoot = root;
		}
		if (method === "turn/completed" && (!params.turn?.id || !lastCodexTurn || params.turn.id === lastCodexTurn || params.turn.id === lastCodexRoot)) idle();
		// the turn it is about: one Codex began by itself, by its id, else ZimmoCanvas's own
		const run = alive(own) && (turnOf ? String(turnOf) === own.codex : !alive(running)) ? own : running;
		if (method === "thread/tokenUsage/updated") {
			const usage = params.tokenUsage ?? {};
			if (typeof usage.modelContextWindow === "number") contextMax = usage.modelContextWindow;
			const total = Number(usage.total?.totalTokens) || 0;
			const used = Number(usage.last?.totalTokens) || null;
			// the first figures after a compaction say how full the window is now
			if (compacting) compacted(used);
			contextUsed = used;
			// figures of this turn alone: any Codex sends for the thread before it (on a resume, say) are not its own
			if (run && !run.finished && (!params.turnId || params.turnId === run.codex)) {
				// the total before this turn is the first figures' total less what that one model call took: a resumed
				// thread (whose total starts again from nothing) and a rewound one (whose total went back) count right
				if (run.tokensBefore === null) run.tokensBefore = Math.max(0, total - (Number(usage.last?.totalTokens) || 0));
				run.tokens = Math.max(0, total - run.tokensBefore);
				run.context = { used: Number(usage.last?.totalTokens) || null, max: contextMax };
				say({ type: "usage", turn: run.turn, tokens: run.tokens, context: run.context });
			}
			return;
		}
		if (!run || run.finished) return;
		// a turn/completed names its turn inside it; one of an earlier turn (a stop Codex outlived) is not this one's
		if (turnOf && (run.codex ? turnOf !== run.codex : pastTurns.has(String(turnOf)))) return;
		if (method === "turn/started" && params.turn?.id) {
			if (!run.codex) run.know(root!);
			if (String(params.turn.id) !== run.codex) run.inner = String(params.turn.id);
		} else if (method === "item/agentMessage/delta") {
			// a review's reviewer writes its findings as a message of its own, told whole when it leaves review mode
			if (run.kind === "words") words.heard(run.turn, String(params.delta ?? ""));
		} else if (method === "turn/plan/updated") {
			run.planned = true;
			say({ type: "event", turn: run.turn, kind: "todo", data: { items: todoOf(params.plan) } });
		} else if (method === "item/started" || method === "item/completed") {
			const item = params.item ?? {};
			if (method === "item/started") items.set(String(item.id), item);
			// a message told whole makes the words still waiting needless, and a delta after it wrong
			if (method === "item/completed" && item.type === "agentMessage") words.drop();
			if (method === "item/completed" && item.type === "plan" && !run.planned) {
				const todo = todoOfText(item.text);
				if (todo.length) say({ type: "event", turn: run.turn, kind: "todo", data: { items: todo } });
			}
			for (const one of linesOf(method === "item/started" ? "started" : "completed", item, options.cwd ?? process.cwd())) {
				if (one.line?.type === "compacted") {
					// told with the figures before it, and after it once Codex says them
					compacted(null);
					compacting = { turn: run.turn, before: contextUsed };
				} else if (one.line) say({ ...one.line, turn: run.turn });
				else if (one.kind === "message" && item.type === "exitedReviewMode") {
					run.review = String(one.data.text).trim();
					say({ type: "event", turn: run.turn, kind: one.kind, data: one.data });
				} else if (one.kind === "message" && run.review !== null && String(one.data.text).trim() === run.review) {
					// the review's findings said again as a message: told once
				} else say({ type: "event", turn: run.turn, kind: one.kind, data: one.data });
			}
		} else if (method === "item/autoApprovalReview/completed") {
			// Codex's Auto review stopped a step: said in words, beside the step's own failed result
			const stopped = reviewStopped(params);
			if (stopped) say({ type: "event", turn: run.turn, kind: "status", data: { note: stopped } });
		} else if (method === "error" && !params.willRetry) {
			run.failed = failureOf(params.error);
			if (params.error?.codexErrorInfo === "usageLimitExceeded" && !run.limit) run.limit = { window: "plan", resets: null };
		} else if (method === "turn/completed") {
			const turn = params.turn ?? {};
			if (turn.status === "failed" && !run.failed) run.failed = failureOf(turn.error);
			if (turn.status === "failed" && turn.error?.codexErrorInfo === "usageLimitExceeded" && !run.limit) run.limit = { window: "plan", resets: null };
			if (typeof turn.durationMs === "number") run.started = Date.now() - turn.durationMs;
			void closeTurn(run);
		}
	}

	/** The person's own Codex MCP servers, by name, to turn off for this thread. */
	async function personalServers(mine: Peer): Promise<string[]> {
		try {
			const read = await mine.call("config/read", { cwd: options.cwd });
			return Object.keys(read?.config?.mcp_servers ?? {});
		} catch {
			return [];
		}
	}

	/** This agent as the shared app-server sees it. */
	const tenant: Tenant = {
		busy: () => alive(running) || alive(own),
		request,
		notified,
		lost(said) {
			if (closed) return;
			peer = null;
			for (const handle of [...asking.values()]) handle.withdraw();
			for (const run of [running, own]) {
				if (!alive(run)) continue;
				run.failed = said;
				finish(run);
			}
			// the helpers ran in the same app-server
			helpers.lost(said);
			// the app-server that ran the thread's turns is gone, and with it any turn still running
			idle();
		},
	};

	/** Joins the shared app-server, started when there is none, and starts the thread: resumed when there is one, else new.
	 *  The app-server is kept as this agent's only once the thread is open under the right rules: a begin that fails
	 *  leaves none, so the next turn begins again rather than run on a thread opened under rules it refused. */
	async function begin() {
		if (closed) throw new Error("This agent has ended");
		// the account's own environment, the same for every agent of this process (the core groups them by account)
		const env: Record<string, string | undefined> = process.env;
		tenants.add(tenant);
		const mine = await appServer();
		/** This agent ended while it began: what it opened is let go. */
		const ended = () => closed || !tenants.has(tenant);
		if (ended()) throw new Error("This agent has ended");
		peer = null;
		let opened: string | null = null;
		try {
			const account = await mine.call("account/read", {}).catch(() => null);
			if (!env[KEY] && account && !account.account && account.requiresOpenaiAuth) {
				// an account's own folder (CODEX_HOME, set by the core) whose sign-in is gone, or no account at all
				throw new Error(env.CODEX_HOME ? "This Codex account is no longer signed in to ChatGPT. Sign in to it again in Settings, under Agents." : "Codex is not signed in on this server. Add an OpenAI API key account or sign in with ChatGPT in Settings, under Agents.");
			}
			const skills = await listSkills(mine);
			// an older Codex has no such call, and no such rules
			allowed = allowedOf(await mine.call("configRequirements/read", {}).catch(() => null));
			const params = threadParamsOf(options, await personalServers(mine), env, skills, allowed);
			if (ended()) throw new Error("This agent has ended");
			let started: Json = null;
			if (thread) {
				try {
					started = await mine.call("thread/resume", { threadId: thread, ...params, excludeTurns: true });
				} catch (error) {
					const why = summaryOf((error as Error)?.message ?? error);
					console.error(`The Codex thread ${thread} could not be resumed, so a new one starts: ${why}`);
					// the person is told, in the turn: the agent no longer remembers what was said before
					pendingNote = `Codex could not reopen the earlier conversation${why ? ` (${why})` : ""}, so this one starts fresh.`;
				}
			}
			if (!started) {
				started = await mine.call("thread/start", params);
				tellRules = true;
			}
			opened = started?.thread?.id ? String(started.thread.id) : null;
			if (ended()) throw new Error("This agent has ended");
			// never run unconfined: the profile must be the one in force, not the person's own sandbox settings
			if (rulesOf(options) && started?.activePermissionProfile?.id !== PROFILE) {
				throw new Error("Codex would not take ZimmoCanvas's sandbox: its own config.toml sets a sandbox of its own (sandbox_mode). Remove that line, or turn the sandbox off in Settings, under Agents.");
			}
			threadParams = params;
			peer = mine;
			thread = String(started.thread.id);
			owners.set(thread, tenant);
			say({ type: "session", session: thread });
			skillCommands = skillCommandsOf(options, skills);
			say({ type: "commands", commands: commandsOf(skillCommands) });
			// opened again under a turn (the app-server had stopped): its note goes in that turn now
			sayNote();
			listing = listModels(mine, String(started.model ?? ""), started.reasoningEffort ?? (typeof options.effort === "string" && options.effort !== "default" ? options.effort : null));
		} catch (error) {
			// a thread opened under rules it refused, or for an agent that ended, is not followed
			if (opened && owners.get(opened) !== tenant) void mine.call("thread/unsubscribe", { threadId: opened }).catch(() => undefined);
			throw error;
		}
	}

	/** The skills Codex would load in the working folder, to turn off those the agent may not use; null when it cannot say. */
	async function listSkills(mine: Peer, forceReload = false): Promise<Json[] | null> {
		try {
			const listed = await mine.call("skills/list", { cwds: [options.cwd ?? process.cwd()], ...(forceReload ? { forceReload: true } : {}) });
			if (!Array.isArray(listed?.data)) return null;
			return listed.data.flatMap((entry: Json) => (Array.isArray(entry?.skills) ? entry.skills : []));
		} catch (error) {
			console.error(`Codex did not list its skills, so only ZimmoCanvas's own are known: ${(error as Error)?.message ?? error}`);
			return null;
		}
	}

	/** A relisting under way, so a burst of skill file changes lists them once. */
	let relisting: Promise<void> | null = null;

	/**
	 * The skill files changed: the commands are told again. A skill a thread started with turned off
	 * stays off until the thread opens again, so only one the agent may use becomes a command.
	 */
	function relistSkills() {
		const mine = peer;
		if (!mine || !thread || relisting) return;
		relisting = listSkills(mine, true)
			.then((skills) => {
				if (peer !== mine || closed || !skills) return;
				const offNow = new Set(((threadParams?.config?.skills?.config ?? []) as Json[]).map((one) => String(one.path)));
				const next = skillCommandsOf(options, skills).filter((one) => !offNow.has(one.path));
				if (JSON.stringify(next) === JSON.stringify(skillCommands)) return;
				skillCommands = next;
				say({ type: "commands", commands: commandsOf(skillCommands) });
			})
			.finally(() => (relisting = null));
	}

	/** Tells the core the models the account can use, and the thinking level the session runs at. */
	async function listModels(mine: Peer, model: string, effort: string | null) {
		try {
			const listed = await mine.call("model/list", { limit: 100 });
			if (peer === mine && Array.isArray(listed?.data)) listedModels = listed.data;
			const models = modelsOf(listed?.data);
			if (peer === mine && models.length) say({ type: "models", models: [{ id: "default", title: "Default" }, ...models] });
			const level = effort ?? (listed?.data ?? []).find((one: Json) => one.id === model)?.defaultReasoningEffort;
			if (peer === mine && level) say({ type: "effort", level: String(level), model: modelName() });
		} catch {}
	}

	/** The app-server, started again when it stopped since the last turn. */
	async function ensure() {
		if (!peer || !peer.alive()) await begin();
	}

	/**
	 * Each turn's overrides: the model, thinking level and approval policy as they are now. Codex keeps
	 * an override for the turns after, so Default is sent as what it stands for (the account's default
	 * model, the model's own thinking level), never left out, or an earlier turn's choice would stay.
	 */
	function turnParamsOf(): Json {
		const bare = isBare(options);
		const rules = rulesOf(options);
		const chosen = defaultsOf(listedModels, options.model, options.effort);
		return {
			...(chosen.model ? { model: chosen.model } : {}),
			...(chosen.effort ? { effort: chosen.effort } : {}),
			approvalPolicy: approvalWithin(approvalOf(options.permission, !!rules, bare), allowed),
			approvalsReviewer: reviewerOf(options.permission, !!rules, bare, allowed),
			...(rules ? {} : { sandboxPolicy: sandboxPolicyOf(options.permission, bare, allowed) }),
		};
	}

	/** Codex's turn id for one of ZimmoCanvas's, from this run or the marks the core kept. */
	function codexTurnOf(turn: string, marks: Json): string {
		takeMarks(began, marks);
		const id = began.get(turn);
		if (!id) throw new Error(`There is no turn ${turn} to go back to in this conversation`);
		return id;
	}

	return {
		async start(given) {
			options = given ?? {};
			thread = typeof options.session === "string" && options.session ? options.session : null;
			takeMarks(began, options.marks);
			try {
				// the sandbox needs Codex's own: where it cannot confine, the agent does not run (E.9)
				if (rulesOf(options) && confinesOf().commands === "none") throw new Error(confinesOf().why ?? "Codex cannot confine an agent on this server");
				await begin();
			} catch (error) {
				console.error(error);
				startFailure = String((error as Error)?.message ?? error);
				// the app-server stays for the others; it ends with the last agent
				peer = null;
			}
			say({ type: "ready", can: { ...CAN, sandbox: confinesOf() } });
		},
		async turn(id, message, context) {
			const run = newRun(id);
			running = run;
			lastTurn = id;
			try {
				if (startFailure) {
					const said = startFailure;
					startFailure = null;
					throw new Error(said);
				}
				await ensure();
				noteRules();
				sayNote();
				// the models are listed before the first turn, so it can name the default model and thinking level
				await listing;
				// a turn Codex began by itself runs to its end first (the core queues behind it; this is a message that crossed it)
				while (alive(own) && !run.stopping && !closed && peer) await untilIdle(IDLE_WAIT);
				// a turn Codex ran on after a stop ended it here would collide with this one: it is waited for, then stopped again
				if (threadBusy && !(await untilIdle(IDLE_WAIT))) {
					if (lastCodexTurn) await peer?.call("turn/interrupt", { threadId: thread, turnId: lastCodexTurn }).catch(() => undefined);
					await untilIdle(IDLE_WAIT);
				}
				if (run.stopping || closed) throw new Error("Stopped before it started");
				const slash = slashOf(message, skillCommands);
				run.sent = true;
				let started: Json = null;
				if (slash?.kind === "compact") {
					// Codex compacts in a turn of its own, which it names when it starts; the turn is not marked, as nothing can go back to before it alone
					run.kind = "compact";
					await peer!.call("thread/compact/start", { threadId: thread });
				} else if (slash?.kind === "review") {
					run.kind = "review";
					started = await peer!.call("review/start", { threadId: thread, target: slash.target, delivery: "inline" });
				} else {
					const cwd = options.cwd ?? process.cwd();
					// a skill is run by name: its words as Codex's own composer writes them ($name), with the skill itself as a part
					const input = slash?.kind === "skill" ? [...inputOf(`$${slash.skill.name}${slash.rest ? ` ${slash.rest}` : ""}`, context, cwd), { type: "skill", name: slash.skill.name, path: slash.skill.path }] : inputOf(message, context, cwd);
					started = await peer!.call("turn/start", { threadId: thread, input, ...turnParamsOf() });
				}
				if (started?.turn?.id) {
					lastCodexRoot = String(started.turn.id);
					// a review's inner turn, when Codex already said it started, is the one to interrupt should it outlive a stop
					if (!run.inner) lastCodexTurn = lastCodexRoot;
					if (!run.codex) run.know(lastCodexRoot);
				}
				if (run.codex && run.kind !== "compact") {
					began.set(id, run.codex);
					say({ type: "mark", turn: id, message: run.codex });
				}
				// stopped before Codex had said which turn it was
				if (run.stopping && run.codex && !run.finished) await peer?.call("turn/interrupt", { threadId: thread, turnId: activeOf(run) }).catch(() => undefined);
			} catch (error) {
				if (!run.failed) run.failed = String((error as Error)?.message ?? error);
				finish(run);
			}
		},
		async steer(id, message, context) {
			const run = [running, own].find((one) => alive(one) && one.turn === id);
			if (!run || !peer) throw new Error("There is no turn running to add this to");
			const expected = await run.known;
			if (run.finished || !peer) throw new Error("There is no turn running to add this to");
			if (run.kind !== "words") throw new Error(run.kind === "compact" ? "Codex is shortening the conversation; send this when it is done" : "Codex is reviewing; send this when the review is done");
			await peer.call("turn/steer", { threadId: thread, input: inputOf(message, context, options.cwd ?? process.cwd()), expectedTurnId: run.inner ?? expected });
		},
		async set(changes) {
			// every turn after carries them (turn/start's overrides); a permission is taken there alone
			if ("model" in changes) options.model = changes.model;
			if ("effort" in changes) options.effort = changes.effort;
			if ("permission" in changes) {
				options.permission = changes.permission;
				tellRules = true;
			}
			if (!("effort" in changes || "model" in changes)) return;
			const chosen = defaultsOf(listedModels, options.model, options.effort);
			// Default is told as the level it stands for, when the model's own is known
			if (chosen.effort) say({ type: "effort", level: chosen.effort, model: modelName() });
			// the turn running takes them at its next step; a compaction or a review has no steps to take them
			const run = [own, running].find((one) => alive(one) && one.kind === "words" && !!activeOf(one));
			if (!run || !peer || !thread) return;
			const live = { ...(chosen.model ? { model: chosen.model } : {}), ...(chosen.effort ? { effort: chosen.effort } : {}) };
			if (!Object.keys(live).length) return;
			const what = Object.keys(live).join(" and ");
			try {
				const answer = await peer.call("turn/settings/update", { threadId: thread, turnId: activeOf(run), ...live });
				if (answer?.status !== "applied") console.error(`Codex's turn had ended before it could take the new ${what}; the next turn takes it`);
			} catch (error) {
				// an older Codex, or the feature off: the next turn takes them, as it would anyway
				console.error(`Codex's running turn did not take the new ${what}, so the next turn does: ${(error as Error)?.message ?? error}`);
			}
		},
		async stop() {
			// the turn running (ZimmoCanvas's, or one Codex began by itself) and every helper still working
			const runs = [running, own].filter(alive);
			for (const handle of [...asking.values()]) handle.withdraw();
			helpers.stop(true);
			for (const run of runs) {
				run.stopping = true;
				// Codex ends an interrupted turn with turn/completed; should it not in time, the turn ends here
				setTimeout(() => finish(run), STOP_WAIT.turn).unref?.();
			}
			await Promise.all(runs.map((run) => (activeOf(run) ? peer?.call("turn/interrupt", { threadId: thread, turnId: activeOf(run) }).catch(() => undefined) : undefined)));
		},
		async rewind(toTurn, marks) {
			if (alive(running) || alive(own)) throw new Error("A turn is running: stop it before going back");
			const before = codexTurnOf(toTurn, marks);
			await ensure();
			// the conversation alone goes back; what the turns did to the deck is the core's to undo (B.5)
			await peer!.call("thread/revert", { threadId: thread, beforeTurnId: before });
			say({ type: "session", session: thread });
		},
		async fork(fromTurn, agent, marks) {
			const last = codexTurnOf(fromTurn, marks);
			await ensure();
			// with the same servers, sandbox and provider as this one: a copy loads the thread's settings again
			const forked = await peer!.call("thread/fork", { ...threadParams, threadId: thread, lastTurnId: last, excludeTurns: true });
			const id = String(forked?.thread?.id ?? "");
			if (!id) throw new Error("Codex did not make a copy of the conversation");
			// the copy is the other agent's: this app-server stops following it
			await peer!.call("thread/unsubscribe", { threadId: id }).catch(() => undefined);
			say({ type: "forked", agent, session: id });
		},
		close() {
			if (closed) return;
			closed = true;
			for (const handle of [...asking.values()]) handle.withdraw();
			// its helpers end with it, unheard of: their threads are let go below
			helpers.stop(false);
			const run = alive(own) ? own : running;
			peer = null;
			const active = run && !run.finished ? activeOf(run) : null;
			leave(tenant, active && thread ? { threadId: thread, turnId: active } : null);
		},
	};
}

export const codexModule: RuntimeModule = { id: "codex", title: "Codex", install: INSTALL, listed: codexListed, make: codex, shared: true, closeAll, login: (method, folder) => codexLogin(method, folder), models: codexModels, limits: codexLimits };
