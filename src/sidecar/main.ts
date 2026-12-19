// The agent sidecar: a runtime's agents in a process of their own (spec E.2), one agent or, for a shared
// runtime, many (below). The core starts it with the runtime's name and speaks JSON lines on its stdin
// and stdout:
//
//   core → { "type": "start", "agent", "session", "cwd", "permission", "mcp": { "url", "key" }, "name", "model", "brief", "role",
//            "effort", "skills", "servers", "marks", "previous" }
//   core → { "type": "turn", "turn", "message", "context": { "subject", "selection", "exposed", "attachments" } }
//   core → { "type": "answer", "ask", "value" } | { "type": "stop" }
//   core → { "type": "steer", "turn", "steer", "message", "context" } | { "type": "unsteer", "steer", "ask" } | { "type": "set", "model"?, "effort"?, "permission"? }
//   core → { "type": "rewind", "toTurn", "marks" } | { "type": "fork", "fromTurn", "agent", "marks" }
//   rt   → { "type": "event", "turn", "kind", "data" } | { "type": "ask", "ask", "question", "choices" }
//   rt   → { "type": "done", "turn", "usage", "session" } | { "type": "session", "session" } | { "type": "withdrawn", "ask" }
//   rt   → { "type": "ready", "can" } | { "type": "commands", … } | { "type": "models", … } | { "type": "usage", … }
//   rt   → { "type": "compacted", … } | { "type": "mark", "turn", "message" } | { "type": "forked", "agent", "session" }
//   rt   → { "type": "effort", "level", "model" }: the thinking level the session runs at
//   rt   → { "type": "steered", "turn", "steer" }: it read words added to a turn
//   rt   → { "type": "unsteered", "steer", "done", "ask"?, "held"? }: whether words asked back were given back
//          (`ask`), or, by itself, that it will never read them
//
// What a runtime can do beyond turns it says in `ready` (spec E.8); the core sends only what it
// declared, so a runtime leaves out whatever it cannot do.
//
// `node main.ts <runtime> --shared`, for a runtime whose module is `shared`, runs many agents in this one
// process: every line each way names the agent it is for (`"for"`, apart from a line's own `agent`, which a
// fork and forked use for the new agent), a `start` adds an agent, and `{ "type": "end", "for" }` ends one;
// the process ends when its input closes.
//
// `node main.ts list` prints the runtimes the server can run, as JSON, and ends.
// `node main.ts models <runtime>` prints the models the account in its environment can use, as a `models` line, and ends.
// `node main.ts limits <runtime>` prints how far that account's plan is used, as a `limits` line, and ends.
// `node main.ts install <runtime> [--update]` installs a runtime ZimmoCanvas keeps for itself (installs.ts).
// `node main.ts login <runtime> <method> <folder>` signs in to a runtime into a new folder, with the runtime's
// own CLI (its module's login: each in the login.ts of its folder).
// It decides nothing and keeps nothing: conversations, turns and permissions are the core's.
// Run by Node as it is: the TypeScript here is types only, which Node strips.

import readline from "node:readline";
import type { Json, Runtime, Wire } from "./contract.ts";
import { installRuntime } from "./installs.ts";
import { describe, moduleOf, MODULES } from "./runtimes.ts";

const send = (line: Json): void => void process.stdout.write(`${JSON.stringify(line)}\n`);

const named = process.argv[2] ?? "";
if (named === "login") {
	// login <runtime> <method> <folder>
	const [runtime, method, folder] = [process.argv[3] ?? "", process.argv[4] ?? "", process.argv[5] ?? ""];
	const module = moduleOf(runtime);
	if (!module?.login) {
		send({ type: "failed", message: `${module?.title ?? runtime} cannot be signed in from ZimmoCanvas` });
		process.exit(2);
	}
	await module.login(method, folder);
	// it ends the process itself once the sign-in is over
	await new Promise(() => undefined);
}
if (named === "install") {
	// a runtime ZimmoCanvas installs for itself, installed or brought up to date (installs.ts)
	const module = moduleOf(process.argv[3] ?? "");
	if (!module?.install && !module?.selfInstall) {
		send({ type: "failed", message: `${process.argv[3] ?? "That runtime"} is not one ZimmoCanvas installs` });
		process.exit(2);
	}
	try {
		const versions = module.selfInstall ? await module.selfInstall.install(send) : await installRuntime(module.id, module.install!, send);
		send({ type: "installed", runtime: module.id, versions });
		process.exit(0);
	} catch (error) {
		send({ type: "failed", runtime: module.id, message: String((error as Error)?.message ?? error) });
		process.exit(1);
	}
}
if (named === "models") {
	// models <runtime>: the account's models, as the runtime lists them, in the `models` line a session says
	const module = moduleOf(process.argv[3] ?? "");
	try {
		const models = module?.models ? await module.models() : [];
		send({ type: "models", models });
		process.exit(0);
	} catch (error) {
		send({ type: "failed", message: String((error as Error)?.message ?? error) });
		process.exit(1);
	}
}
if (named === "limits") {
	// limits <runtime>: how far the account's plan is used, in the `limits` line a session says
	const module = moduleOf(process.argv[3] ?? "");
	try {
		if (!module?.limits) throw new Error(`${module?.title ?? "That runtime"} cannot be asked for its plan's limits`);
		send({ type: "limits", ...(await module.limits()) });
		process.exit(0);
	} catch (error) {
		send({ type: "failed", message: String((error as Error)?.message ?? error) });
		process.exit(1);
	}
}
if (named === "list") {
	send(await Promise.all(MODULES.map(describe)));
	process.exit(0);
}
const module = moduleOf(named);
if (!module) {
	console.error(`The sidecar does not know the runtime "${named}". It knows: ${MODULES.map((one) => one.id).join(", ")}.`);
	process.exit(2);
	throw new Error("unreachable");
}
const shared = process.argv.includes("--shared");
if (shared && !module.shared) {
	console.error(`${module.title} runs one agent a process: start it without --shared.`);
	process.exit(2);
}

/** One agent this process runs: its runtime, the questions it asked, and its lines in order. */
interface Hosted {
	runtime: Runtime;
	asked: Map<string, (value: Json) => void>;
	/** Settles once the runtime's start is over, however it went, so a question that does not queue behind turns still waits for that. */
	started: Promise<void>;
	markStarted(): void;
	/** Why its start failed, when it did: a new start replaces it. */
	failed: string | null;
	/** Lines are taken one at a time, in the order they came; an answer never waits behind a turn. */
	line: Promise<unknown>;
	/** How many lines it was handed, and the count when the person last asked it to stop: a turn handed before that stop and not yet begun does not run. */
	seen: number;
	stoppedAt: number;
}

const hosted = new Map<string, Hosted>();
let asks = 0;

/** A line said for an agent: in a shared process it names the agent it is for. */
const sayFor = (agent: string) => (line: Json) => send(shared ? { ...line, for: agent } : line);

/** An agent's runtime, made with a wire whose every line names the agent when the process is shared. */
function host(agent: string): Hosted {
	const say = sayFor(agent);
	const asked = new Map<string, (value: Json) => void>();
	const wire: Wire = {
		say,
		ask(turn, question, choices, detail, extra) {
			const id = `a${++asks}`;
			const answer = new Promise<Json>((resolve) => asked.set(id, resolve));
			// a helper's question names its helper (E.2 helpers)
			say({ type: "ask", ask: id, turn, question, choices, ...(detail ? { detail } : {}), ...(extra?.helper ? { helper: extra.helper } : {}) });
			// a question taken back is answered with null, so whatever waited on it goes on and can end
			return { id, answer, withdraw: () => { const then = asked.get(id); if (asked.delete(id)) { say({ type: "withdrawn", ask: id }); then?.(null); } } };
		},
	};
	let markStarted: () => void = () => undefined;
	const started = new Promise<void>((resolve) => (markStarted = resolve));
	return { runtime: module!.make(wire), asked, started, markStarted, failed: null, line: Promise.resolve(), seen: 0, stoppedAt: 0 };
}

/** How long the process waits for its agents to shut down before it exits; under the core's 3 s. */
const SHUTDOWN_WITHIN = 2000;

/** Ends one agent of this process. */
function end(agent: string): Promise<void> {
	const one = hosted.get(agent);
	if (!one) return Promise.resolve();
	hosted.delete(agent);
	// its open questions are answered with nothing and forgotten, so none is withdrawn after it ended
	const open = [...one.asked.values()];
	one.asked.clear();
	for (const then of open) then(null);
	try {
		return Promise.resolve(one.runtime.close()).catch((error) => console.error(error));
	} catch (error) {
		console.error(error);
		return Promise.resolve();
	}
}

/** The agent a line is for: the one it names in a shared process, else this process's one agent. */
const SOLO = "";
function take(text: string) {
	let said: Json;
	try {
		said = JSON.parse(text);
	} catch {
		return;
	}
	const agent = shared ? String(said?.for ?? "") : SOLO;
	if (said?.type === "end") return void end(agent);
	if (shared && !agent) return;
	const say = sayFor(agent);
	let one = hosted.get(agent);
	// a start for an agent whose start failed begins it anew
	if (one?.failed !== null && one?.failed !== undefined && said?.type === "start") {
		void end(agent);
		one = undefined;
	}
	if (!one) {
		// an agent is added by its start; a turn for one not here is answered, so it never waits for nothing
		if (said?.type === "turn") return say({ type: "done", turn: said.turn, usage: {}, error: "This agent is not running in its runtime. Send the message again to start it." });
		if (said?.type !== "start") return;
		one = host(agent);
		hosted.set(agent, one);
	}
	const { runtime } = one;
	const seq = ++one.seen;
	if (said?.type === "answer") {
		const then = one.asked.get(String(said.ask));
		one.asked.delete(String(said.ask));
		return then?.(said.value);
	}
	if (said?.type === "stop") {
		one.stoppedAt = seq;
		return void runtime.stop().catch((error) => console.error(error));
	}
	// what fills the window is asked while a turn runs, too: it waits only for the runtime's start to be over
	if (said?.type === "context") {
		const ask = String(said.ask ?? "");
		if (!runtime.context) return say({ type: "context", ask, error: "This runtime does not say what fills its context window" });
		const mine = one;
		return void one.started
			.then(async () => {
				if (mine.failed === null) return runtime.context!(ask);
				say({ type: "context", ask, error: mine.failed });
			})
			.catch((error) => say({ type: "context", ask, error: String(error?.message ?? error) }));
	}
	// words for the running turn do not wait behind it
	if (said?.type === "steer") {
		const steer = typeof said.steer === "string" ? said.steer : undefined;
		return void runtime.steer?.(String(said.turn), String(said.message ?? ""), said.context ?? {}, steer).catch((error) => {
			console.error(error);
			// not taken (the turn had just ended): given back, so the core makes them the next turn
			if (steer) say({ type: "unsteered", steer, done: true });
		});
	}
	// nor do words asked back: whether they were given back is answered at once
	if (said?.type === "unsteer") {
		const answer = (done: boolean) => say({ type: "unsteered", ask: said.ask, steer: said.steer, done });
		if (!runtime.unsteer) return answer(false);
		return void runtime.unsteer(String(said.steer ?? "")).then(answer, (error) => (console.error(error), answer(false)));
	}
	const mine = one;
	one.line = one.line.then(async () => {
		try {
			if (said.type === "start") {
				try {
					await runtime.start(said);
				} finally {
					mine.markStarted();
				}
			} else if (said.type === "turn") {
				// stopped before it began: it ends at once, as stopped
				if (mine.stoppedAt > seq) return say({ type: "done", turn: said.turn, usage: {}, stopped: true });
				await runtime.turn(String(said.turn), String(said.message ?? ""), said.context ?? {});
				// a turn the runtime took after a failed start means it is running now
				mine.failed = null;
			}
			else if (said.type === "set") await runtime.set?.(said);
			else if (said.type === "rewind") await runtime.rewind?.(String(said.toTurn), said.marks ?? {}, said.files === true);
			else if (said.type === "fork") await runtime.fork?.(String(said.fromTurn), String(said.agent ?? ""), said.marks ?? {});
		} catch (error: Json) {
			console.error(error);
			const message = String(error?.message ?? error);
			if (said.type === "turn") say({ type: "done", turn: said.turn, usage: {}, error: message });
			// a rewind or fork that failed is told, so the conversation says so rather than nothing happening
			else if (said.type === "rewind" || said.type === "fork" || said.type === "set") say({ type: "failed", of: said.type, agent: said.agent, message });
			// a start that failed is kept: each turn after it tries the runtime again and ends with its words, and a new
			// start replaces it; the runtime's own close is left to that, or to the end
			else if (said.type === "start") mine.failed = message;
		}
	});
}

/** Ends every agent, and what the module shares among them, then the process: once they are done, or after a while. */
let closing = false;
function closeAll() {
	if (closing) return;
	closing = true;
	const done = Promise.all([...hosted.keys()].map(end)).then(() => module!.closeAll?.());
	void Promise.race([done, new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WITHIN))]).finally(() => setTimeout(() => process.exit(0), 20));
}

// in a shared process one agent's stray error must not end the others: it is logged, and they go on
if (shared) {
	process.on("unhandledRejection", (error) => console.error("unhandled rejection:", error));
	process.on("uncaughtException", (error) => console.error("uncaught exception:", error));
}

const stdin = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
stdin.on("line", take);
// the core closed its end (it stopped, or ended this runtime): this program goes too
stdin.on("close", closeAll);
process.stdout.on("error", () => process.exit(0));
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, closeAll);
