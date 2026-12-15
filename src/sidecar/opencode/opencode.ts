// The OpenCode runtime (spec E.2): OpenCode 2 (anomalyco/opencode, npm @opencode/cli), driven for
// the core. One OpenCode server (`opencode serve`, on a free port of 127.0.0.1, behind a password
// made for it) serves every agent of the sidecar process: the module is `shared`, so the core runs
// all the OpenCode agents of one account and one set of sandbox rules in one process, and they share
// the server's memory (about 360 MB each when every agent ran its own). The server starts when the
// first agent needs it and ends with the last. Each agent has a session of its own, each turn one
// prompt into it, and the server's one event stream is routed to the agent whose session it names,
// turned into the contract's lines: message, tool.call, tool.result, file.changed, usage, done. The
// questions OpenCode asks its host (may this tool run: a permission request; the agent's own
// questions: a form) become asks the core shows the person, and their answers are replied to it.
//
// ZimmoCanvas installs OpenCode itself (installs.ts): the program from npm, into its own folder.
// The HTTP API is the one OpenCode documents at /openapi.json; it is called with fetch rather than
// through @opencode/client, which says of itself it is a private generation target.
//
// What is the same for every agent goes in OPENCODE_CONFIG_CONTENT when the server starts, laid over
// the person's own OpenCode configuration: ZimmoCanvas's skills. What is each agent's own is given
// to the server while it runs, so agents never see each other's tools or words:
//   - the deck's tools: a remote MCP server of the agent's own, zimmo_<tag> with the agent's key,
//     added in the agent's working folder (PUT /api/experimental/mcp/<name>); its tools are named
//     zimmo_<tag>_<call>, said to the core as zimmo_<call>
//   - its permission: a ruleset on its session that also denies every zimmo_ tool but its own and
//     the skills it may not use; OpenCode leaves denied tools and skills out of what the model sees.
//     A helper session its session starts (the subagent tool) is made with a copy of these rules, so
//     a helper, whatever OpenCode agent it runs as, can no more reach another agent's tools than its
//     owner can (checked against OpenCode 2.5.1). The copy is taken once, so whenever the agent's
//     rules change they are laid on its helpers too, and on each helper again as it is made
//   - its words: an instruction entry on its session (PUT …/instructions/entries/zimmocanvas)
//   - its model and thinking level: its session's model
// The person's own MCP servers, when the agent may use them, are added the same way under their own
// names, shared by the agents that have them and denied to those that do not.
//
// Sign-in is OpenCode's own: the providers the person connected with `opencode auth login` (its
// auth.json, which OpenCode 2 takes in), a provider's key in its usual variable, an OpenCode Zen key
// in OPENCODE_API_KEY, or OpenCode's free models, which need no account at all. The agents' sessions
// are kept in a database of ZimmoCanvas's own (OPENCODE_DB, beside the program), not the person's.
//
// The sandbox (E.9): OpenCode has no system sandbox of its own for its shell commands, so with the sandbox
// on the whole shared server is started inside the system's (Seatbelt on macOS, bubblewrap on Linux), and
// every tool and command it runs inherits it: writes only in the deck, the read-and-write folders, the
// temporary folders and OpenCode's own state; nothing of the home folder read but those, OpenCode's
// configuration and its program; blocked paths neither way. `can.sandbox` is declared only where that
// wrapper exists; elsewhere a turn under the sandbox is refused rather than run unconfined.
//
// Beyond turns (E.8): the reply streams as `delta`s (at most 20 a second); the todowrite tool's list is a
// `todo` event (the tool is experimental in 2.5.1, so it is turned on for the server); pictures attached to
// a turn go with the prompt as data: URLs; the context breakdown is OpenCode's own (context/usage), and the
// plan limits are its OpenCode Go allowance and Console budgets (usage/limits); a rewind can put back the
// files the agent's own tools changed since (OpenCode's revert, from its snapshots); helpers' tokens and
// cost are counted as the agent's.
//
// The server never outlives the sidecar, even one killed outright: it runs under a small watchdog
// (`sh` on macOS and Linux, Node on Windows) that holds a pipe from the sidecar and ends the server,
// and what it started, once that pipe closes, which the system does when the sidecar is gone.
//
// Helpers (`can.helpers`): OpenCode's subagent tool runs each subagent in a child session of the agent's,
// always in the background: the call returns at once and the child goes on, also after the turn that
// started it has ended. Each child is a helper: announced with a `helper` event when it is made, its steps
// said as the usual events tagged with `helper` and the turn that started it, its end said with a summary.
// When a helper finishes, OpenCode hands its last words to the agent's session as a <background-result>
// and wakes it: when no turn of the core's runs, that run is a turn the runtime begins itself (`begun`).
//
//   ZIMMO_OPENCODE_BIN   another program to run in place of OpenCode (the suite's stand-in)

import { randomBytes } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import type { Json, Runtime, RuntimeModule, Wire } from "../contract.ts";
import { guideFor, isBare, wordsOf } from "../instructions.ts";
import type { Rules } from "../sandbox.ts";
import { backgroundOf, commandOf, contentOf, decisionOf, filesOf, formQuestions, formValue, helperTitle, modelsOf, permissionAsk, summaryOf, titleOf, todoItems, tokensOf, wokenBy, writtenBy } from "./events.ts";
import { CAN, opencodeListed, opencodeModels } from "./listing.ts";
import { SANDBOX, UNCONFINED } from "./sandbox.ts";
import { addServers, at, hub, INSTALL, leave, type Member, othersServers, request, type Server, serverFor, sessionOf, stopServer } from "./server.ts";
import { mcpOf, modelRef, plainName, type Rule, rulesOf, skillFolders, skillRules, toolsOf } from "./setup.ts";
import { contextOf, limitHit, limitsOf } from "./usage.ts";

/** A helper session the agent's session (or one of its helpers) started, as the core is told of it. */
interface Helper {
	/** Its session's id, which is also its id on the wire and its background job's. */
	id: string;
	title: string;
	/** The turn that started it (or last set it working again), whose conversation its steps belong to. */
	turn: string;
	state: "running" | "done" | "failed" | "stopped";
	/** Its last words, the summary when it ends. */
	last: string;
	/** Its tool calls by id, so its permission requests name the tool and its input. */
	tools: Map<string, { name: string; input?: Json }>;
	/** The files it was said to change, each said once. */
	changed: Set<string>;
	/** Says it stopped when OpenCode, asked to cancel it, did not say so itself. */
	stopTimer?: ReturnType<typeof setTimeout>;
}

/** A helper's summary when it ended without a word. */
const ENDED = { done: "Finished", failed: "Failed", stopped: "Stopped" };

/** The tools that hand work to a helper session. */
const HANDOFF = new Set(["subagent", "task"]);

/** The least time between two `delta`s of a turn's words: at most 20 a second. */
const STREAM_EVERY = 50;

export function opencode(wire: Wire): Runtime {
	let options: Json = {};
	let server: Server | null = null;
	let attaching: Promise<void> | null = null;
	let closed = false;
	let refusal = "";
	/** The sandbox's rules it runs under, when the sandbox is on and the server can be confined. */
	let sandboxRules: Rules | null = null;
	/** The name of its own MCP server for the deck, whose tools are named <deck>_<call>. */
	let deck = "";
	/** The rules that keep it to the skills it may use. */
	let skillRuleset: Rule[] = [];
	/** The agent's session; the helper sessions it starts are routed to it too, and their questions are its. */
	let session = "";
	let turn = "";
	let started = 0;
	let stopping = false;
	let compacting = false;
	let stopTimer: ReturnType<typeof setTimeout> | null = null;
	/** The session's running totals, and the tokens it had when the turn began. */
	let tokens = 0;
	let cost = 0;
	let tokensAt = 0;
	/** The running totals of each of its helper sessions, which are the agent's too. */
	const helperUsage = new Map<string, { tokens: number; cost: number }>();
	/** All its tokens (its session's and its helpers') when the last turn ended: the next turn counts from there, with what helpers used between. */
	let counted = 0;
	/** The reply's words heard as they are written and not yet said, gathered so at most 20 `delta`s a second go out. */
	const words: { text: string; timer: ReturnType<typeof setTimeout> | null } = { text: "", timer: null };
	let commands: string[] = [];
	/** The message that began each turn, by turn: where a rewind or a fork cuts; kept by the core between runs. */
	const began = new Map<string, string>();
	/** Tool calls of the turn by id: their name (said when the model starts writing the call) and input. */
	const tools = new Map<string, { name: string; input?: Json }>();
	/** The helper sessions it started, by session id, from the moment each is made; ended ones are kept, as OpenCode may wake them again. */
	const helperList = new Map<string, Helper>();
	/** The subagent calls made but whose session is not yet made, by the session that called: what each was handed. */
	const handoffs = new Map<string, Json[]>();
	/** Questions waiting for the person, by the permission request's or form's id; a helper's names it, and outlives the turn. */
	const open = new Map<string, { withdraw(): void; helper?: string }>();
	const changed = new Set<string>();
	/**
	 * The turns, in order, and those in which its tools changed files and those whose steps OpenCode took a
	 * snapshot of. OpenCode 2.5.1 keeps snapshots only in a folder under git, so a rewind can put files back
	 * only from turns it took them in; a turn that changed files without one is why none can go back.
	 */
	const turnOrder: string[] = [];
	const changedIn = new Set<string>();
	const snapshotIn = new Set<string>();
	/** Its events, taken one at a time in the order they came. */
	let queue: Promise<void> = Promise.resolve();
	/** The last turn there was, the core's or one begun: whose a helper made with none running is. */
	let lastTurn = "";
	/** The running turn is one the runtime began itself; what a turn of the core's waits on until it has ended. */
	let begun: { ended: Promise<void>; end(): void } | null = null;
	/** The <background-result>s OpenCode handed its session since its last run began: what wakes it when idle. */
	let woken: (NonNullable<ReturnType<typeof backgroundOf>> & { inbox: string })[] = [];
	/** Helpers the person stopped, whose cancelled result OpenCode still hands the session (2.5.1 does, and wakes it). */
	const stoppedHelpers = new Set<string>();
	/** A run woken only by helpers the person stopped, being interrupted unseen; a turn of the core's waits for it to end. */
	let quiet: { ended: Promise<void>; end(): void } | null = null;
	/** The prompt the running turn of the core's sent, and the prompts its session holds not yet taken into a run. */
	let prompted = "";
	const queued = new Set<string>();

	const event = (kind: string, data: Json) => wire.say({ type: "event", turn, kind, data });
	/** Every token and the cost it has used: its session's running totals and its helpers'. */
	const allTokens = () => tokens + [...helperUsage.values()].reduce((sum, one) => sum + one.tokens, 0);
	const allCost = () => cost + [...helperUsage.values()].reduce((sum, one) => sum + one.cost, 0);
	/** One step of a helper: under the turn that started it, tagged with its id, also after that turn ended. */
	const helperEvent = (helper: Helper, kind: string, data: Json) => wire.say({ type: "event", turn: helper.turn, helper: helper.id, kind, data });
	/** A question for the person, of the turn's or of a helper's (under the turn that started it, tagged with its id). */
	const askOf = (helper: Helper | undefined, question: string, choices: string[], detail?: Json) =>
		helper ? wire.ask(helper.turn, question, choices, detail, { helper: helper.id }) : wire.ask(turn, question, choices, detail);
	const cwd = () => options.cwd ?? process.cwd();
	const rules = () => rulesOf(options.permission ?? "edit", isBare(options), deck, [...skillRuleset, ...othersServers(member).map((name) => ({ action: `${name}_*`, resource: "*", effect: "deny" as const }))]);

	const member: Member = {
		cwd: "",
		take(e) {
			queue = queue.then(() => heard(e)).catch((error) => console.error(error));
		},
		lost(code) {
			server = null;
			for (const helper of helperList.values()) endHelper(helper, "failed", `OpenCode's server stopped (${code})`);
			void finish({ error: `OpenCode's server stopped (${code}) during the turn` });
		},
		async refresh() {
			await layRules();
		},
	};

	async function call(method: string, path: string, body?: Json): Promise<Json> {
		if (!server) throw new Error("OpenCode's server is not running");
		return request(server, method, path, body);
	}

	/** The helper sessions its session started, which OpenCode still routes to it. */
	function helpers(): string[] {
		return [...hub.owners].filter(([id, owner]) => owner === member && id !== session).map(([id]) => id);
	}

	/**
	 * Lays its rules on its session and on every helper session it started. OpenCode copies a session's rules
	 * into a helper when it makes it and never again, so a helper still running, or taken up again later by
	 * the subagent tool, would otherwise keep the permission and the servers it was made with.
	 */
	async function layRules() {
		if (!server || !session) return;
		const now = rules();
		await call("PATCH", `/api/session/${session}`, { permissions: now });
		await Promise.all(helpers().map((id) => layHelperRules(id, now)));
	}

	/** Lays its rules on one helper session; one already gone is let be. */
	async function layHelperRules(id: string, now: Rule[] = rules()) {
		try {
			await call("PATCH", `/api/session/${id}`, { permissions: now });
		} catch (error) {
			if ((error as { status?: number }).status !== 404) console.error(`OpenCode did not take the rules for the helper session ${id}: ${(error as Error)?.message ?? error}`);
		}
	}

	/** Joins the shared server (starting it when none runs) and sets the agent up there: its tools, its session, its words. */
	async function attach() {
		if (server || closed) return;
		attaching ??= (async () => {
			member.cwd = cwd();
			hub.members.add(member);
			let joined: Server;
			try {
				joined = await serverFor(member.cwd, sandboxRules);
				// the core runs the agents of one set of sandbox rules in one process; never one on a server confined otherwise
				if (!closed && joined.rules !== (sandboxRules ? JSON.stringify(sandboxRules) : "")) throw new Error("OpenCode's server in this process runs under other sandbox rules than this agent's");
			} catch (error) {
				// not on the server after all: it neither keeps it running nor is told of the others' servers
				if (!closed) leave(member, null, "");
				throw error;
			}
			if (closed) return;
			server = joined;
			try {
				await addServers(joined, member, mcpOf(options, deck), deck);
				skillRuleset = await skillsFor();
				const opened = await openSession(session || options.session);
				useSession(opened.id, opened);
				await sayGuide();
			} catch (error) {
				server = null;
				throw error;
			}
		})().finally(() => {
			attaching = null;
		});
		await attaching;
	}

	/** The skills it may use: ZimmoCanvas's always, the person's when allowed (OpenCode's own are always kept). */
	async function skillsFor(): Promise<Rule[]> {
		if (isBare(options)) return [];
		const allowed = ["own", ...(Array.isArray(options.skills) && options.skills.includes("user") ? ["user"] : [])];
		// a server just started lists no skills for a folder until it has loaded it (a second or so): asked again until it does
		for (let tries = 0; tries < 40 && !closed; tries++) {
			try {
				const listed = (await call("GET", `/api/skill?${at(member.cwd)}`))?.data;
				if (Array.isArray(listed) && listed.length) return skillRules(listed.map((skill: Json) => ({ id: String(skill.id), path: skill.path })), allowed);
			} catch (error) {
				console.error(`OpenCode did not list its skills: ${(error as Error)?.message ?? error}`);
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
		// ZimmoCanvas's own, by their folders' names
		return skillRules(skillFolders().map((folder) => ({ id: folder.split(/[\\/]/).at(-1)!, path: join(folder, "SKILL.md") })), allowed);
	}

	/** Gives its session the words for the agent, as an instruction entry of its own. */
	async function sayGuide() {
		const value = guideFor(options, { toolPrefix: `${deck}_` });
		await call("PUT", `/api/experimental/session/${session}/instructions/entries/zimmocanvas`, { value });
	}

	async function heard(e: Json) {
		const data = e?.data ?? {};
		const from = sessionOf(data);
		if (e.type === "permission.asked") return void askPermission(data);
		if (e.type === "permission.replied") return withdraw(String(data.requestID));
		if (e.type === "form.created") return void askForm(data.form);
		if (e.type === "form.cancelled" || e.type === "form.replied") return withdraw(String(data.id));
		if (e.type === "experimental.job.updated") return heardJob(data.info);
		if (from !== session) return heardHelper(e, from);
		if (e.type === "session.usage.updated") {
			tokens = tokensOf(data.tokens);
			cost = Number(data.cost) || 0;
			sayUsage();
			return;
		}
		if (e.type === "session.inbox.enqueued") {
			// a person's prompt waiting for a run, or the result of background work, which wakes the session when idle
			if (data.item?.type === "user") queued.add(String(data.inboxID));
			const result = data.item?.type === "synthetic" ? backgroundOf(data.item?.payload?.text) : null;
			if (result) woken.push({ ...result, inbox: String(data.inboxID) });
			return;
		}
		if (e.type === "session.inbox.delivered" || e.type === "session.inbox.cancelled") {
			// a result taken into a running turn wakes nothing; a stopped helper's taken in is done with
			const id = String(data.inboxID);
			queued.delete(id);
			for (const result of woken.filter((one) => one.inbox === id)) stoppedHelpers.delete(result.session);
			woken = woken.filter((one) => one.inbox !== id);
			return;
		}
		if (quiet) {
			if (e.type === "session.execution.succeeded" || e.type === "session.execution.failed" || e.type === "session.execution.interrupted") quiet.end();
			return;
		}
		// a run no turn of the core's asked for: OpenCode woke the session for a helper's result
		if (e.type === "session.execution.started" && !turn) return wake();
		if (!turn) return;
		if (e.type === "session.tool.input.started") tools.set(String(data.id), { name: plainName(String(data.name), deck) });
		else if (e.type === "session.tool.called") {
			const tool = tools.get(String(data.id)) ?? { name: "tool" };
			tool.input = data.input ?? {};
			tools.set(String(data.id), tool);
			if (HANDOFF.has(tool.name)) handedOff(session, tool.input);
			sayWords();
			// the to-do list is a checklist, not a tool call
			if (tool.name === "todowrite") return event("todo", { items: todoItems(tool.input) });
			// the agent's own questions are asks, not tool calls
			if (tool.name !== "question") event("tool.call", { id: String(data.id), name: tool.name, title: titleOf(tool.name, tool.input), input: tool.input });
		} else if (e.type === "session.tool.success" || e.type === "session.tool.failed") {
			const tool = tools.get(String(data.id));
			if (tool?.name === "question" || tool?.name === "todowrite") return;
			const failed = e.type === "session.tool.failed";
			event("tool.result", { use: String(data.id), content: failed ? String(data.error?.message ?? contentOf(data.content)) : contentOf(data.content), error: failed });
			if (!failed && tool) for (const path of writtenBy(tool.name, tool.input, cwd())) fileChanged(path, tool.name);
		} else if (e.type === "session.text.delta") {
			if (typeof data.delta === "string" && data.delta) heardWords(data.delta);
		} else if (e.type === "session.text.ended") {
			// the words still gathered go first; the message holds them all
			sayWords();
			if (String(data.text ?? "").trim()) event("message", { text: String(data.text) });
		} else if (e.type === "session.step.ended" || e.type === "session.step.failed") {
			if (typeof data.snapshot === "string" && data.snapshot) snapshotIn.add(turn);
			// files OpenCode saw change in a step (a patch, a command that wrote), not yet told by a tool; a step
			// that failed may still have changed some before it did
			for (const path of Array.isArray(data.files) ? data.files : []) fileChanged(isAbsolute(String(path)) ? String(path) : resolve(cwd(), String(path)), "opencode");
		} else if (e.type === "session.retry.scheduled") {
			event("status", { retry: data.attempt, message: String(data.error?.message ?? "") });
		} else if (e.type === "session.compaction.ended") {
			wire.say({ type: "compacted", turn, before: null, after: null });
			if (compacting) await finish({});
		} else if (e.type === "session.compaction.failed") {
			if (compacting) await finish({ error: String(data.error?.message ?? "The conversation could not be shortened") });
		} else if (e.type === "session.execution.succeeded" || e.type === "session.execution.failed") {
			// a run that ended while the turn's prompt still waits in the session's inbox was another's (a helper's
			// result OpenCode woke the session for just as the turn began): the turn goes on in the run that takes it
			if (prompted && queued.has(prompted)) return;
			if (e.type === "session.execution.succeeded") await finish({});
			else await finish({ error: String(data.error?.message ?? "The turn failed") });
		} else if (e.type === "session.execution.interrupted") await finish(stopping || data.reason === "user" ? { stopped: true } : { error: `OpenCode stopped the turn (${data.reason ?? "interrupted"})` });
	}

	/**
	 * A run OpenCode started by itself. Woken only by the results of helpers the person stopped, it is interrupted
	 * unseen: the person stopped that work, and the agent takes the results in at its next turn. Otherwise it is a
	 * turn of the runtime's own.
	 */
	function wake() {
		const results = woken;
		woken = [];
		if (results.length && results.every((result) => stoppedHelpers.has(result.session))) {
			for (const result of results) stoppedHelpers.delete(result.session);
			let end = () => undefined as void;
			const ended = new Promise<void>((resolve) => (end = resolve));
			const timer = setTimeout(() => quiet?.end(), 5000);
			quiet = {
				ended,
				end() {
					clearTimeout(timer);
					quiet = null;
					end();
				},
			};
			call("POST", `/api/session/${session}/interrupt`).catch(() => quiet?.end());
			return;
		}
		const first = results.find((result) => !stoppedHelpers.has(result.session)) ?? null;
		begin(wokenBy(first, first?.session ? helperList.get(first.session)?.title : undefined));
	}

	/** Begins a turn of its own for a run OpenCode started by itself, which goes on as any turn and ends with one `done`. */
	function begin(why: string) {
		const id = `r-${randomBytes(4).toString("hex")}`;
		let end = () => undefined as void;
		const ended = new Promise<void>((resolve) => (end = resolve));
		begun = { ended, end };
		turn = id;
		lastTurn = id;
		turnOrder.push(id);
		started = Date.now();
		stopping = false;
		compacting = false;
		prompted = "";
		tokensAt = counted;
		tools.clear();
		changed.clear();
		wire.say({ type: "begun", turn: id, why });
	}

	/** A subagent call: what it hands over names the helper session it is about to make. */
	function handedOff(by: string, input: Json) {
		const waiting = handoffs.get(by) ?? [];
		waiting.push(input ?? {});
		handoffs.set(by, waiting);
	}

	/** A helper session made: told to the core under the turn that started it, with what it was handed as its title. */
	function meet(id: string, parent: string, title?: string): Helper {
		const known = helperList.get(id);
		if (known) return known;
		const handed = handoffs.get(parent)?.shift();
		const helper: Helper = {
			id,
			title: title || helperTitle(handed),
			// a helper of a helper belongs to the turn its parent does, even after that turn ended
			turn: turn || helperList.get(parent)?.turn || lastTurn,
			state: "running",
			last: "",
			tools: new Map(),
			changed: new Set(),
		};
		helperList.set(id, helper);
		wire.say({ type: "event", turn: helper.turn, kind: "helper", data: { id, title: helper.title, state: "running" } });
		return helper;
	}

	/** A helper ended, once per run of it: told with its last words as the summary; its questions are taken back. */
	function endHelper(helper: Helper, state: "done" | "failed" | "stopped", summary = helper.last) {
		if (helper.stopTimer) clearTimeout(helper.stopTimer);
		helper.stopTimer = undefined;
		if (helper.state !== "running") return;
		helper.state = state;
		for (const [id, asking] of [...open]) if (asking.helper === helper.id) withdraw(id);
		helper.tools.clear();
		wire.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state, summary: summaryOf(summary || helper.last) || ENDED[state] } });
	}

	/**
	 * OpenCode's background job for a subagent, which says what the helper was handed when it starts and how it
	 * ended (also when it was cancelled, which its session may not say). Other jobs (commands, pictures) are not helpers.
	 */
	function heardJob(info: Json) {
		if (info?.kind !== "subagent" || !info.childSessionID) return;
		const id = String(info.childSessionID);
		if (hub.owners.get(id) !== member && hub.owners.get(String(info.sessionID)) === member) hub.owners.set(id, member);
		const title = helperTitle({ description: info.description ?? info.title, agent: info.agent });
		const helper = helperList.get(id) ?? meet(id, String(info.sessionID ?? ""), title);
		if (info.status === "completed") endHelper(helper, "done");
		else if (info.status === "error") endHelper(helper, "failed");
		else if (info.status === "cancelled") endHelper(helper, "stopped");
	}

	/**
	 * An event of a helper session its session started. A new helper is given the agent's rules as they are now
	 * (OpenCode made it with a copy of its owner's, which may since have changed) and told to the core; each of
	 * its steps is said as the turn's would be, tagged with it, also after the turn that started it ended.
	 */
	function heardHelper(e: Json, from: string) {
		const data = e?.data ?? {};
		if (e.type === "session.created") {
			void layHelperRules(from);
			meet(from, String(data.parentID ?? ""));
			return;
		}
		const helper = helperList.get(from);
		if (!helper) return;
		if (e.type === "session.usage.updated") {
			// a helper's tokens and cost are the agent's
			helperUsage.set(from, { tokens: tokensOf(data.tokens), cost: Number(data.cost) || 0 });
			sayUsage();
			return;
		}
		if (e.type === "session.execution.started") {
			if (helper.state === "running") return;
			// woken again (the agent sent it more work): it works for the turn that did so, when one runs
			helper.state = "running";
			helper.turn = turn || helper.turn;
			helper.last = "";
			helper.changed.clear();
			wire.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state: "running" } });
		} else if (e.type === "session.tool.input.started") helper.tools.set(String(data.id), { name: plainName(String(data.name), deck) });
		else if (e.type === "session.tool.called") {
			const tool = helper.tools.get(String(data.id)) ?? { name: "tool" };
			tool.input = data.input ?? {};
			helper.tools.set(String(data.id), tool);
			if (HANDOFF.has(tool.name)) handedOff(from, tool.input);
			if (tool.name !== "question") helperEvent(helper, "tool.call", { id: String(data.id), name: tool.name, title: titleOf(tool.name, tool.input), input: tool.input });
		} else if (e.type === "session.tool.success" || e.type === "session.tool.failed") {
			const tool = helper.tools.get(String(data.id));
			helper.tools.delete(String(data.id));
			if (tool?.name === "question") return;
			const failed = e.type === "session.tool.failed";
			helperEvent(helper, "tool.result", { use: String(data.id), content: failed ? String(data.error?.message ?? contentOf(data.content)) : contentOf(data.content), error: failed });
			if (!failed && tool) for (const path of writtenBy(tool.name, tool.input, cwd())) helperFileChanged(helper, path, tool.name);
		} else if (e.type === "session.text.ended") {
			const text = String(data.text ?? "");
			if (!text.trim()) return;
			helper.last = text;
			helperEvent(helper, "message", { text });
		} else if (e.type === "session.step.ended" || e.type === "session.step.failed") {
			for (const path of Array.isArray(data.files) ? data.files : []) helperFileChanged(helper, isAbsolute(String(path)) ? String(path) : resolve(cwd(), String(path)), "opencode");
		} else if (e.type === "session.retry.scheduled") {
			helperEvent(helper, "status", { retry: data.attempt, message: String(data.error?.message ?? "") });
		} else if (e.type === "session.execution.succeeded") endHelper(helper, "done");
		else if (e.type === "session.execution.failed") endHelper(helper, "failed", String(data.error?.message ?? "") || helper.last);
		else if (e.type === "session.execution.interrupted") endHelper(helper, "stopped");
	}

	/** The running turn's figures so far: what it used (with its helpers'), and the running cost. */
	function sayUsage() {
		if (turn) wire.say({ type: "usage", turn, tokens: Math.max(0, allTokens() - tokensAt), cost: allCost() });
	}

	/** Says the gathered words as one `delta`; nothing when there are none. */
	function sayWords() {
		if (words.timer) clearTimeout(words.timer);
		words.timer = null;
		if (words.text && turn) event("delta", { text: words.text });
		words.text = "";
	}

	/** New words of the reply: gathered, and said within STREAM_EVERY. */
	function heardWords(text: string) {
		words.text += text;
		words.timer ??= setTimeout(sayWords, STREAM_EVERY);
	}

	function fileChanged(path: string, tool: string) {
		changedIn.add(turn);
		if (changed.has(path)) return;
		changed.add(path);
		event("file.changed", { path, tool });
	}

	/** A file a helper changed: the agent's change, under the turn that started the helper. */
	function helperFileChanged(helper: Helper, path: string, tool: string) {
		if (helper.changed.has(path)) return;
		helper.changed.add(path);
		helperEvent(helper, "file.changed", { path, tool });
	}

	function withdraw(id: string) {
		const asking = open.get(id);
		open.delete(id);
		asking?.withdraw();
	}

	/** The helper a session is, when it is one of the agent's helpers rather than its own session. */
	const helperAt = (id: unknown) => (String(id ?? "") !== session ? helperList.get(String(id ?? "")) : undefined);

	async function askPermission(request: Json) {
		const id = String(request.id);
		const helper = helperAt(request.sessionID);
		const source = request.source?.type === "tool" ? (helper ? helper.tools : tools).get(String(request.source.id)) : undefined;
		const asked = permissionAsk({ ...request, action: plainName(String(request.action ?? ""), deck) || request.action }, source);
		const asking = askOf(helper, asked.question, asked.choices, asked.detail);
		open.set(id, { withdraw: asking.withdraw, ...(helper ? { helper: helper.id } : {}) });
		const answer = await asking.answer;
		// withdrawn: answered elsewhere, or the turn stopped
		if (!open.has(id) || answer == null) return;
		open.delete(id);
		const decision = decisionOf(answer);
		await call("POST", `/api/session/${request.sessionID}/permission/${id}/reply`, { decision, ...(decision === "reject" ? { message: "The person said no to this." } : {}) }).catch((error) => console.error(error));
	}

	async function askForm(form: Json) {
		const id = String(form?.id ?? "");
		if (!id) return;
		const helper = helperAt(form.sessionID);
		const answers: Record<string, Json> = {};
		for (const field of formQuestions(form)) {
			const asking = askOf(helper, field.question, field.choices, field.header ? { header: field.header } : undefined);
			open.set(id, { withdraw: asking.withdraw, ...(helper ? { helper: helper.id } : {}) });
			const answer = await asking.answer;
			if (!open.has(id) || answer == null) return;
			const choices = (form.fields ?? []).find((one: Json) => String(one.key) === field.key)?.options;
			answers[field.key] = formValue(field, choices, answer);
		}
		open.delete(id);
		await call("POST", `/api/session/${form.sessionID}/form/${id}/reply`, { answer: answers }).catch((error) => console.error(error));
	}

	/**
	 * Stops a running helper: its background job is cancelled (so it hands the agent no result that would wake
	 * it), or, when OpenCode does not take that, its session is interrupted. Said as stopped when OpenCode does not.
	 */
	async function stopHelper(helper: Helper) {
		// the server as it is now: an agent ending lets go of it while its helpers are still being stopped
		const on = server;
		if (helper.state !== "running" || !on) return;
		stoppedHelpers.add(helper.id);
		helper.stopTimer ??= setTimeout(() => endHelper(helper, "stopped"), 4000);
		try {
			await request(on, "POST", `/api/experimental/job/${helper.id}/cancel?${at(member.cwd)}`);
		} catch {
			await request(on, "POST", `/api/session/${helper.id}/interrupt`).catch((error) => console.error(`OpenCode did not stop the helper ${helper.id}: ${(error as Error)?.message ?? error}`));
		}
	}

	/** Ends the running turn, once: its figures, then `done`. */
	async function finish(extra: Json) {
		if (!turn) return;
		const ending = turn;
		const wasBegun = begun;
		turn = "";
		begun = null;
		prompted = "";
		compacting = false;
		if (stopTimer) clearTimeout(stopTimer);
		stopTimer = null;
		// a helper's questions outlive the turn, as the helper does
		for (const [id, asking] of [...open]) if (!asking.helper) withdraw(id);
		// words still gathered belong to this turn, said before its end
		if (words.text) {
			turn = ending;
			sayWords();
			turn = "";
		}
		const [usage, limits] = server && session ? await Promise.all([briefly(`/api/experimental/session/${session}/context/usage`), briefly(`/api/experimental/usage/limits?${at(member.cwd)}`)]) : [null, null];
		const window = usage?.data?.window;
		// measured is 0 until the session's first step has run; the estimate stands in for it till then
		const context = window && typeof window.limit === "number" ? { used: Number(window.measured || usage.data.estimatedTotal) || 0, max: window.limit } : null;
		const plan = limitsOf(limits?.data);
		const all = allTokens();
		const used = Math.max(0, all - tokensAt);
		counted = all;
		wire.say({ type: "usage", turn: ending, tokens: used, cost: allCost(), context, ...(plan.length ? { limits: plan } : {}) });
		// a turn that failed at a plan limit is told as one, so the core can offer another account (3.20)
		const hit = extra.error ? limitHit(plan) : null;
		if (hit) wire.say({ type: "limit", ...hit });
		wire.say({ type: "done", turn: ending, ...(session ? { session } : {}), ...extra, usage: { tokens: used, ms: Date.now() - started, cost: allCost(), context } });
		stopping = false;
		tools.clear();
		changed.clear();
		wasBegun?.end();
	}

	/** One GET to the server that gives up after 1.5 seconds, or on an error, with null: for figures a turn's end need not wait on. */
	async function briefly(path: string): Promise<Json> {
		try {
			return await Promise.race([call("GET", path), new Promise((resolve) => setTimeout(() => resolve(null), 1500))]);
		} catch {
			return null;
		}
	}

	/** Tells the core the models its account can use and its commands. */
	async function listAbilities() {
		try {
			// like the skills, the models of a folder still loading come as none: asked again a few times
			let models: Json = null;
			for (let tries = 0; tries < 5 && !closed; tries++) {
				models = await call("GET", `/api/model?${at(member.cwd)}`);
				if (Array.isArray(models?.data) && models.data.length) break;
				await new Promise((resolve) => setTimeout(resolve, 1000));
			}
			wire.say({ type: "models", models: modelsOf(models?.data) });
		} catch (error) {
			console.error(error);
		}
		try {
			const said = await call("GET", `/api/command?${at(member.cwd)}`);
			commands = (Array.isArray(said?.data) ? said.data : []).map((one: Json) => String(one.name));
			const theirs = commands.filter((name) => name !== "compact").map((name) => ({ name, args: "", about: "", from: "runtime" }));
			wire.say({ type: "commands", commands: [{ name: "compact", args: "", about: "Shorten the conversation", from: "runtime" }, ...theirs] });
		} catch (error) {
			console.error(error);
		}
	}

	/** The thinking level the session runs at, when the agent has one (E.8). */
	function sayEffort() {
		if (typeof options.effort === "string" && options.effort) wire.say({ type: "effort", level: options.effort, model: options.model && options.model !== "default" ? options.model : "default" });
	}

	/** Goes on in another session: the agent's own from now on, and the events about it routed here. */
	function useSession(id: string, totals: { tokens: number; cost: number } = { tokens: 0, cost: 0 }) {
		for (const [one, owner] of hub.owners) if (owner === member) hub.owners.delete(one);
		// the helpers of another session were that conversation's, and their figures with it
		if (id !== session) helperUsage.clear();
		session = id;
		hub.owners.set(id, member);
		tokens = totals.tokens;
		cost = totals.cost;
		counted = allTokens();
		wire.say({ type: "session", session });
	}

	/** A copy of the session cut at one turn (before its message, or including the turn), with the totals OpenCode gives the copy. */
	async function copyCut(cutAt: string, including: boolean, marks: Json): Promise<{ id: string; tokens: number; cost: number }> {
		for (const [one, message] of Object.entries(marks && typeof marks === "object" ? marks : {})) if (!began.has(one) && typeof message === "string") began.set(one, message);
		const cut = began.get(cutAt);
		if (!session || !cut) throw new Error(`There is no turn ${cutAt} to go back to in this session`);
		const turns = [...began.keys()].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
		const before = including ? began.get(turns[turns.indexOf(cutAt) + 1] ?? "") : cut;
		const forked = await call("POST", `/api/session/${session}/fork`, before ? { before } : {});
		const id = String(forked?.data?.id ?? "");
		if (!id) throw new Error("OpenCode did not make the copy of the conversation");
		// OpenCode 2.5.1 starts a copy's totals at nothing, though it holds the history; a server that copies them
		// says so here, and the next turn counts only from them, never the copied history as new
		return { id, tokens: tokensOf(forked.data.tokens), cost: Number(forked.data.cost) || 0 };
	}

	/**
	 * Puts back the files the agent's own tools changed in a session since one of its messages, from OpenCode's
	 * snapshots: a revert staged there with its files, then made lasting. The session it is done in is the one
	 * the conversation leaves (the copy goes on), so cutting it there loses nothing. Says what went back.
	 */
	async function putFilesBack(from: string, toTurn: string): Promise<string> {
		const message = began.get(toTurn)!;
		let staged: Json;
		try {
			staged = (await call("POST", `/api/session/${from}/revert/stage`, { messageID: message, files: true }))?.data;
		} catch (error) {
			throw new Error(`The files could not be put back (${(error as Error)?.message ?? error}), so nothing went back`);
		}
		const count = Array.isArray(staged?.files) ? staged.files.length : 0;
		if (!count) {
			await call("DELETE", `/api/session/${from}/revert`).catch(() => undefined);
			const since = turnOrder.includes(toTurn) ? turnOrder.slice(turnOrder.indexOf(toTurn)) : turnOrder;
			if (since.some((one) => changedIn.has(one) && !snapshotIn.has(one))) throw new Error("The files could not be put back: OpenCode keeps copies of the files it changes only in a folder under git, and this deck is not one, so nothing went back. Rewind without undoing the files, or make the deck a git repository");
			return "No files had changed since then, so none were put back.";
		}
		// the files are back once staged; making it lasting only cuts the session that is left behind
		await call("POST", `/api/session/${from}/revert/commit`).catch((error) => console.error(`OpenCode did not finish the revert in ${from}: ${(error as Error)?.message ?? error}`));
		return `Put back ${count} ${count === 1 ? "file" : "files"} the agent changed since then.`;
	}

	/** The model reference for a change of model or level; OpenCode's default model when none is named. */
	async function refFor(model: unknown, effort: unknown): Promise<Json> {
		const ref = modelRef(model, effort);
		if (ref) return ref;
		const fallback = await call("GET", `/api/model/default?${at(member.cwd)}`);
		const data = fallback?.data ?? {};
		return { providerID: String(data.providerID), id: String(data.modelID ?? data.id), ...(typeof effort === "string" && effort ? { variant: effort } : {}) };
	}

	/** The agent's session: the one it resumes when OpenCode still has it, else a new one; with its totals. */
	async function openSession(resume: unknown): Promise<{ id: string; tokens: number; cost: number; resumed: boolean }> {
		if (typeof resume === "string" && resume) {
			try {
				const found = (await call("GET", `/api/session/${resume}`))?.data ?? {};
				if (found.id) {
					// the permission and model may have changed while it was stopped
					await call("PATCH", `/api/session/${found.id}`, { permissions: rules() });
					const ref = modelRef(options.model, options.effort);
					if (ref) await call("POST", `/api/session/${found.id}/model`, { model: ref });
					return { id: String(found.id), tokens: tokensOf(found.tokens), cost: Number(found.cost) || 0, resumed: true };
				}
			} catch (error) {
				if ((error as { status?: number }).status !== 404) throw error;
				console.error(`OpenCode no longer has the session ${resume}: a new one starts.`);
			}
		}
		const ref = modelRef(options.model, options.effort);
		const made = await call("POST", "/api/session", { location: { directory: member.cwd }, permissions: rules(), ...(ref ? { model: ref } : {}) });
		const id = String(made?.data?.id ?? "");
		if (!id) throw new Error("OpenCode did not start a session");
		return { id, tokens: 0, cost: 0, resumed: false };
	}

	return {
		async start(given) {
			options = given ?? {};
			for (const [one, message] of Object.entries(options.marks && typeof options.marks === "object" ? options.marks : {})) if (typeof message === "string") began.set(one, message);
			if (options.sandbox && typeof options.sandbox === "object") {
				// never run unconfined: where the server cannot be started inside the system's sandbox, its turns are refused
				if (!SANDBOX) {
					refusal = UNCONFINED;
					wire.say({ type: "ready", can: CAN });
					return;
				}
				sandboxRules = options.sandbox as Rules;
			}
			deck = toolsOf(options.agent);
			await attach();
			wire.say({ type: "ready", can: CAN });
			sayEffort();
			void listAbilities();
		},
		async turn(id, message, context) {
			// a turn the runtime began itself is running: OpenCode would take these words into that run, so the
			// turn waits for it to end (the core, which takes a begun turn as the current one, normally waits too)
			while (begun || quiet) await (begun ?? quiet)!.ended;
			turn = id;
			lastTurn = id;
			turnOrder.push(id);
			prompted = "";
			started = Date.now();
			stopping = false;
			compacting = false;
			tokensAt = counted;
			tools.clear();
			changed.clear();
			if (refusal) return finish({ error: refusal });
			try {
				// the server went away since the last turn: it starts again, and the conversation goes on in the same session
				await attach();
				const command = commandOf(message, commands);
				if (command?.name === "compact") {
					compacting = true;
					await call("POST", `/api/session/${session}/compact`, {});
					return;
				}
				// pictures go with the words; other attachments are named in them by their addresses
				const files = command ? [] : filesOf(context?.attachments, cwd());
				const sent = command
					? await call("POST", `/api/session/${session}/command`, { name: command.name, text: command.text })
					: await call("POST", `/api/session/${session}/prompt`, { text: wordsOf(message, context), ...(files.length ? { files } : {}) });
				const messageID = sent?.data?.id;
				if (typeof messageID === "string" && turn === id) prompted = messageID;
				if (typeof messageID === "string") {
					began.set(id, messageID);
					wire.say({ type: "mark", turn: id, message: messageID });
				}
			} catch (error) {
				await finish({ error: `OpenCode did not take the message: ${(error as Error)?.message ?? error}` });
			}
		},
		async steer(id, message, context) {
			if (!turn || turn !== id) throw new Error("There is no turn running to add this to");
			// taken by the running turn before its next model call. The turn may have ended on the server since it
			// was last heard of: `resume: false` keeps the words for the session's next turn then, rather than
			// starting a run no turn of the core's watches
			const files = filesOf(context?.attachments, cwd());
			await call("POST", `/api/session/${session}/prompt`, { text: wordsOf(message, context), ...(files.length ? { files } : {}), delivery: "steer", resume: false });
		},
		async set(changes) {
			if ("model" in changes) options.model = changes.model;
			if ("effort" in changes) options.effort = changes.effort;
			if ("permission" in changes) options.permission = changes.permission;
			if (refusal) return;
			// not on the server now: the session takes the changes when the agent is set up there again
			if (!server || !session) {
				if ("model" in changes || "effort" in changes) sayEffort();
				return;
			}
			if ("model" in changes || "effort" in changes) {
				await call("POST", `/api/session/${session}/model`, { model: await refFor(options.model, options.effort) });
				sayEffort();
			}
			if ("permission" in changes) await layRules();
		},
		async stop() {
			// its helpers stop with it, also those working on after their turn ended
			const helpersStopped = Promise.all([...helperList.values()].map((helper) => stopHelper(helper)));
			if (!turn) return void (await helpersStopped);
			stopping = true;
			for (const id of [...open.keys()]) withdraw(id);
			const stopped = turn;
			// the turn ends when OpenCode says it was interrupted; after 4 seconds, whatever it says
			stopTimer = setTimeout(() => {
				if (turn === stopped) void finish({ stopped: true });
			}, 4000);
			try {
				await call("POST", `/api/session/${session}/interrupt`);
			} catch (error) {
				console.error(error);
				if (turn === stopped) await finish({ stopped: true });
			}
			await helpersStopped;
		},
		async context(ask) {
			await attach();
			const said = await call("GET", `/api/experimental/session/${session}/context/usage`);
			const breakdown = contextOf(said?.data, deck);
			wire.say(breakdown ? { type: "context", ask, breakdown } : { type: "context", ask, error: "OpenCode did not say what fills the window" });
		},
		async rewind(toTurn: string, marks: Json, files = false) {
			await attach();
			// back to before the turn: the conversation goes on from a copy cut there, with the agent's rules and words
			const was = session;
			const copy = await copyCut(toTurn, false, marks);
			let restored = "";
			if (files) {
				try {
					restored = await putFilesBack(was, toTurn);
				} catch (error) {
					// the files could not go back: the conversation stays as it is too, and the copy goes
					call("DELETE", `/api/session/${copy.id}`).catch(() => undefined);
					throw error;
				}
			}
			useSession(copy.id, copy);
			await call("PATCH", `/api/session/${session}`, { permissions: rules() });
			await sayGuide();
			if (restored) wire.say({ type: "event", turn: toTurn, kind: "status", data: { note: restored } });
		},
		async fork(fromTurn, agent, marks) {
			await attach();
			// a copy up to and with the turn, for another agent, which lays its own rules and words on it when it starts; this one goes on as it was
			wire.say({ type: "forked", agent, session: (await copyCut(fromTurn, true, marks)).id });
		},
		close() {
			if (closed) return;
			closed = true;
			for (const id of [...open.keys()]) withdraw(id);
			// helpers still working would go on unwatched on the shared server: they are cancelled, as far as it takes it
			for (const helper of helperList.values()) {
				void stopHelper(helper).catch(() => undefined);
				if (helper.stopTimer) clearTimeout(helper.stopTimer);
			}
			const was = server;
			// a turn still running would go on unwatched on the shared server: it is interrupted
			if (was && session && turn) void request(was, "POST", `/api/session/${session}/interrupt`).catch(() => undefined);
			server = null;
			if (hub.members.has(member)) leave(member, was, deck);
		},
	};
}

export const opencodeModule: RuntimeModule = {
	id: "opencode",
	title: "OpenCode",
	install: INSTALL,
	models: opencodeModels,
	listed: opencodeListed,
	make: opencode,
	// one OpenCode server for every agent of the process, each with its own session, tools key, words and settings
	shared: true,
	closeAll: stopServer,
};
