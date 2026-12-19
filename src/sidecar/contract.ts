// What a runtime is to the sidecar (spec E.2): the lines it is handed and says (Wire, Runtime), what it
// tells of itself before any agent runs (Descriptor), and the module that brings it all (RuntimeModule).
// main.ts drives these, runtimes.ts lists them, and each runtime's folder fills them in. Types alone.

import type { Install } from "./installs.ts";

export type Json = any;

/** What a runtime is handed to speak to the core. */
export interface Wire {
	say(line: Json): void;
	/** Asks the person something through the core and waits for the answer, however long it takes. */
	ask(turn: string, question: string, choices: string[], detail?: Json, extra?: { helper?: string }): { id: string; answer: Promise<Json>; withdraw(): void };
}

/** One runtime: what it does with each line of the core's. What it can do beyond turns it says in `ready` (E.8). */
export interface Runtime {
	start(options: Json): Promise<void>;
	turn(turn: string, message: string, context: Json): Promise<void>;
	stop(): Promise<void>;
	/** Adds words to the running turn, taken at its next step. `steer` is the core's name for them: a runtime that can recall says `{ type: "steered", turn, steer }` when it read them. */
	steer?(turn: string, message: string, context: Json, steer?: string): Promise<void>;
	/** Gives back words added to a turn that it has not read (can.recall): true when it will never read them, false when it has. */
	unsteer?(steer: string): Promise<boolean>;
	/** Changes the model, thinking level or permission without a restart. */
	set?(changes: Json): Promise<void>;
	/** Says what fills its context window, part by part, as `{ type: "context", ask, breakdown }` (or `error`). */
	context?(ask: string): Promise<void>;
	/** Goes back to before a turn. */
	rewind?(toTurn: string, marks: Json, files?: boolean): Promise<void>;
	/** A copy of the conversation up to and with a turn, for another agent; says `forked`. */
	fork?(fromTurn: string, agent: string, marks: Json): Promise<void>;
	/** Ends this agent; what it returns is waited on (a little) before the process exits. */
	close(): void | Promise<void>;
}

/** What `list` says of a runtime (E.2's Descriptor). */
export interface Descriptor {
	runtime: string;
	title: string;
	ready: boolean;
	why?: string;
	models: { id: string; title: string; effort?: string[]; about?: string }[];
	can: Json;
	/** How it is paid for (runtime.list's `accounts` is the person's accounts for it, which the core adds):
	 *  key: the environment variable an API key goes in, and keyTitle what to call such a key;
	 *  login: the sign-ins ZimmoCanvas can run for it (the module's `login`), each into a folder of the account's own;
	 *  folderEnv: the variables that point the runtime at such an account's folder when an agent of it runs. */
	auth?: { key?: string; keyTitle?: string; login?: LoginMethod[]; folderEnv?: string[] };
	/** "asked": its plan limits can be asked for at any time (the module's `limits`); else they are known only as its agents tell them. */
	limits?: "asked";
	/** "shared": one sidecar process runs every agent of this runtime paid by one account under one set of
	 *  sandbox rules (the module's `shared`), each line naming its agent; else, left out, one process an agent. */
	process?: "shared";
	/** For debugging alone (echo): the core leaves it out of runtime.list unless it runs with ZIMMO_DEBUG. */
	debug?: boolean;
	/** For a runtime ZimmoCanvas installs for itself: whether it is installed, and at which versions. */
	install?: { managed: true; installed: boolean; versions: Record<string, string> };
}

/** One way to sign in to a runtime, as the Add account wizard offers it. */
export interface LoginMethod {
	method: string;
	title: string;
	sub?: string;
	/** It signs in the runtime's own login on the server, the one its CLI keeps for everyone (Antigravity's,
	 *  in the system keychain), not an account folder of ZimmoCanvas's: the core keeps no account for it, and
	 *  agents with no account of their own then use it. */
	shared?: boolean;
	/** It is billed by use, as a key is (Claude's Anthropic Console sign-in): the wizard offers it inside the
	 *  runtime's API choice, as the way to go without a key, rather than as a subscription. */
	api?: boolean;
}

export interface RuntimeModule {
	id: string;
	title: string;
	/** What ZimmoCanvas installs for it from npm; none for one installed another way (`selfInstall`) or needing nothing (echo). */
	install?: Install;
	/** A runtime installed some other way (a signed download, say): what is installed, and how to install or update it. */
	selfInstall?: { installed(): Record<string, string>; install(say: (line: object) => void): Promise<Record<string, string>> };
	/** Whether it can run here, its models and what it can do. Called without installing anything. */
	listed(): Promise<Omit<Descriptor, "install">>;
	make(wire: Wire): Runtime;
	/**
	 * One process runs many agents (`node main.ts <runtime> --shared`): `make` is called once per agent in the
	 * same process, each with its own wire, and the module shares what is costly among them (one Codex app-server,
	 * one OpenCode server, one loaded Pi SDK), keeping each agent's own session, tools key, model and permission.
	 * A Runtime's `close` ends that agent alone; `closeAll` is called once when the process ends. The core groups
	 * agents by runtime, account and sandbox rules, so every agent in a process has the same environment.
	 */
	shared?: boolean;
	closeAll?(): void | Promise<void>;
	/**
	 * Signs an account in, into `folder` (a new, empty folder of the account's own), for `node main.ts login <runtime> <method> <folder>`.
	 * It speaks JSON lines on stdout and stdin, and ends the process when it is over:
	 *   says  { type: "link", url, code?, paste? }   the page to open; with `code`, the code to enter there (a device code), and
	 *                                               `paste: false` when nothing comes back by hand; else the page shows a code to paste back
	 *   reads { type: "code", code }                 that code, when `paste` is not false
	 *   says  { type: "done", email?, org?, plan?, kind? } | { type: "failed", message }
	 */
	login?(method: string, folder: string): Promise<void>;
	/**
	 * The models the account in this process's environment can use, asked of the runtime itself with no turn
	 * and no cost, for `node main.ts models <runtime>`: the core runs it with an account's variables (its folder
	 * or key) when it knows no list for that account yet, so the model menu is the account's own from the start.
	 */
	models?(): Promise<Descriptor["models"]>;
	/**
	 * How far the plan of the account in this process's environment is used, asked of the runtime itself with
	 * no turn and no cost, for `node main.ts limits <runtime>` (3.22). Throws when the runtime gives no answer.
	 */
	limits?(): Promise<PlanLimits>;
}

/** A plan by its name and every limit it has; no limits for an account that has no plan (a key, say). */
export interface PlanLimits {
	plan: string | null;
	/** Each with its window, `used` from 0 to 1, `resets` in epoch ms, `status`, and `title` for a limit on one model. */
	limits: Json[];
}
