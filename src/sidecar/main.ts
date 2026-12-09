// The agent sidecar: one agent's runtime as a process of its own (spec E.2). The core starts it
// with the runtime's name and speaks JSON lines on its stdin and stdout:
//
//   core → { "type": "start", "agent", "session", "cwd", "permission", "mcp": { "url", "key" }, "name", "model", "brief", "role" }
//   core → { "type": "turn", "turn", "message", "context": { "subject", "selection", "exposed" } }
//   core → { "type": "answer", "ask", "value" } | { "type": "stop" } | { "type": "rewind", "toTurn" } | { "type": "fork", "fromTurn" }
//   rt   → { "type": "event", "turn", "kind", "data" } | { "type": "ask", "ask", "question", "choices" }
//   rt   → { "type": "done", "turn", "usage", "session" } | { "type": "session", "session" } | { "type": "withdrawn", "ask" }
//
// `node main.ts list` prints the runtimes this machine can run, as JSON, and ends.
// It decides nothing and keeps nothing: conversations, turns and permissions are the core's.
// Run by Node as it is: the TypeScript here is types only, which Node strips.

import readline from "node:readline";
import { claude, claudeListed } from "./claude.ts";
import { echo } from "./echo.ts";

type Json = any;

/** What a runtime is handed to speak to the core. */
export interface Wire {
	say(line: Json): void;
	/** Asks the person something through the core and waits for the answer, however long it takes. */
	ask(turn: string, question: string, choices: string[], detail?: Json): { id: string; answer: Promise<Json>; withdraw(): void };
}

/** One runtime: what it does with each line of the core's. */
export interface Runtime {
	start(options: Json): Promise<void>;
	turn(turn: string, message: string, context: Json): Promise<void>;
	stop(): Promise<void>;
	rewind?(toTurn: string): Promise<void>;
	fork?(fromTurn: string): Promise<void>;
	close(): void;
}

const RUNTIMES: Record<string, (wire: Wire) => Runtime> = { claude, echo };

const send = (line: Json) => process.stdout.write(`${JSON.stringify(line)}\n`);

const named = process.argv[2] ?? "";
if (named === "list") {
	send([await claudeListed(), { runtime: "echo", title: "Echo", ready: true, why: "Says back what it is told. For trying ZimmoCanvas out without an account.", models: [] }]);
	process.exit(0);
}
const make = RUNTIMES[named];
if (!make) {
	console.error(`The sidecar does not know the runtime "${named}". It knows: ${Object.keys(RUNTIMES).join(", ")}.`);
	process.exit(2);
	throw new Error("unreachable");
}

const asked = new Map<string, (value: Json) => void>();
let asks = 0;
const wire: Wire = {
	say: send,
	ask(turn, question, choices, detail) {
		const id = `a${++asks}`;
		const answer = new Promise<Json>((resolve) => asked.set(id, resolve));
		send({ type: "ask", ask: id, turn, question, choices, ...(detail ? { detail } : {}) });
		// a question taken back is answered with null, so whatever waited on it goes on and can end
		return { id, answer, withdraw: () => { const then = asked.get(id); if (asked.delete(id)) { send({ type: "withdrawn", ask: id }); then?.(null); } } };
	},
};
const runtime: Runtime = make(wire);

/** Lines are taken one at a time, in the order they came; an answer never waits behind a turn. */
let line: Promise<unknown> = Promise.resolve();
function take(text: string) {
	let said: Json;
	try {
		said = JSON.parse(text);
	} catch {
		return;
	}
	if (said?.type === "answer") {
		const then = asked.get(String(said.ask));
		asked.delete(String(said.ask));
		return then?.(said.value);
	}
	if (said?.type === "stop") return void runtime.stop().catch((error) => console.error(error));
	line = line.then(async () => {
		try {
			if (said.type === "start") await runtime.start(said);
			else if (said.type === "turn") await runtime.turn(String(said.turn), String(said.message ?? ""), said.context ?? {});
			else if (said.type === "rewind") await runtime.rewind?.(String(said.toTurn));
			else if (said.type === "fork") await runtime.fork?.(String(said.fromTurn));
		} catch (error: Json) {
			console.error(error);
			if (said.type === "turn") send({ type: "done", turn: said.turn, usage: {}, error: String(error?.message ?? error) });
		}
	});
}

const stdin = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
stdin.on("line", take);
// the core closed its end (it stopped, or ended this agent's runtime): this program goes too
stdin.on("close", () => {
	runtime.close();
	setTimeout(() => process.exit(0), 50);
});
process.stdout.on("error", () => process.exit(0));
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => { runtime.close(); process.exit(0); });
