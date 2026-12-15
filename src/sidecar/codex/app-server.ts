// The app-server this process shares among its agents: JSON-RPC over its stdio, one JSON object a line.
//
// Started when the first agent needs it, ended when the last one closes (or the process ends), and
// started again by the next turn should it stop meanwhile, each agent then resuming its own thread.
// Codex names the thread in its notifications and requests, so each goes to the agent following that
// thread; a thread Codex spawned for a helper belongs to the agent whose thread spawned it.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import readline from "node:readline";
import type { Json } from "../contract.ts";
import { binOf, type Install } from "../installs.ts";
import { SKILLS } from "./skills.ts";

/** What ZimmoCanvas installs to run Codex: the CLI, whose program has the app-server in it. */
export const INSTALL: Install = { npm: ["@openai/codex"], bin: "codex" };

export interface Peer {
	call(method: string, params?: Json): Promise<Json>;
	notify(method: string, params?: Json): void;
	alive(): boolean;
	child: ChildProcess;
}

/** The program to run: the stand-in when asked, else the Codex ZimmoCanvas installed. */
function programOf(): { command: string; args: string[] } {
	const standIn = process.env.ZIMMO_CODEX_BIN;
	if (standIn) return /\.(m?js)$/.test(standIn) ? { command: process.execPath, args: [standIn, "app-server"] } : { command: standIn, args: ["app-server"] };
	const bin = binOf("codex", INSTALL);
	if (!bin) throw new Error("Codex is not installed yet. ZimmoCanvas installs it on first use; if that failed, run `node src/sidecar/main.ts install codex` in the ZimmoCanvas folder.");
	return { command: bin, args: ["app-server"] };
}

/** Starts an app-server and speaks to it: calls answered by id, its own requests and notifications handed on. */
export function open(env: Record<string, string | undefined>, onRequest: (method: string, params: Json, id: Json) => Promise<Json>, onNotify: (method: string, params: Json) => void, onExit: (said: string) => void): Peer {
	const { command, args } = programOf();
	const child = spawn(command, args, { env: env as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"], shell: process.platform === "win32" && command.endsWith(".cmd") });
	let next = 0;
	let alive = true;
	let stderr = "";
	const waiting = new Map<number, { resolve(value: Json): void; reject(error: Error): void }>();
	const write = (message: Json) => {
		if (alive) child.stdin?.write(`${JSON.stringify(message)}\n`);
	};
	child.stderr?.on("data", (data: Buffer) => {
		stderr = (stderr + data.toString()).slice(-4000);
	});
	readline.createInterface({ input: child.stdout!, crlfDelay: Infinity }).on("line", (text) => {
		let message: Json;
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		if (typeof message?.method === "string" && message.id !== undefined) {
			onRequest(message.method, message.params ?? {}, message.id).then(
				(result) => write({ id: message.id, result }),
				(error) => write({ id: message.id, error: { code: -32603, message: String(error?.message ?? error) } }),
			);
		} else if (typeof message?.method === "string") {
			onNotify(message.method, message.params ?? {});
		} else if (message?.id !== undefined) {
			const then = waiting.get(Number(message.id));
			waiting.delete(Number(message.id));
			if (message.error) then?.reject(new Error(String(message.error.message ?? "Codex refused the call")));
			else then?.resolve(message.result);
		}
	});
	const gone = (said: string) => {
		if (!alive) return;
		alive = false;
		for (const then of waiting.values()) then.reject(new Error(said));
		waiting.clear();
		onExit(said);
	};
	child.on("error", (error) => gone(`Codex could not be started: ${error.message}`));
	child.on("exit", (code, signal) => {
		const last = stderr.trim().split("\n").filter((line) => line && !/WebSocket/.test(line)).slice(-2).join(" ");
		gone(`Codex stopped (${signal ?? code})${last ? `: ${last}` : ""}`);
	});
	child.stdin?.on("error", () => undefined);
	return {
		child,
		alive: () => alive,
		notify: (method, params) => write({ method, ...(params === undefined ? {} : { params }) }),
		call: (method, params) =>
			new Promise((resolve, reject) => {
				if (!alive) return reject(new Error("Codex is not running"));
				const id = ++next;
				waiting.set(id, { resolve, reject });
				write({ id, method, params: params ?? {} });
			}),
	};
}

/** Ends an app-server: its input closed, which ends it by itself, and a signal in case it does not. */
export function quit(peer: Peer) {
	try {
		peer.child.stdin?.end();
	} catch {}
	try {
		peer.child.kill();
	} catch {}
}

/** What the shared app-server needs of each agent on it. */
export interface Tenant {
	/** Whether a turn of its own is running. */
	busy(): boolean;
	request(method: string, params: Json, id: Json): Promise<Json>;
	notified(method: string, params: Json): void;
	/** The app-server stopped, with these words. */
	lost(said: string): void;
}

/** The agents of this process that have not closed. */
export const tenants = new Set<Tenant>();
/** Which agent each thread Codex is running belongs to. */
export const owners = new Map<string, Tenant>();
let live: Peer | null = null;
let starting: Promise<Peer> | null = null;
let exitHooked = false;

/** The agent a request naming no thread is for: the only one, or else the only one with a turn running. */
function loneTenant(): Tenant | null {
	if (tenants.size === 1) return [...tenants][0]!;
	const busy = [...tenants].filter((one) => one.busy());
	return busy.length === 1 ? busy[0]! : null;
}

function routeRequest(method: string, params: Json, id: Json): Promise<Json> {
	const threadId = params?.threadId;
	const tenant = threadId ? owners.get(String(threadId)) : loneTenant();
	// refused rather than guessed: an approval answered by the wrong person's agent would be worse than none
	if (!tenant) return Promise.reject(new Error(threadId ? `ZimmoCanvas follows no thread ${threadId}` : `ZimmoCanvas cannot tell which agent ${method} is for`));
	return tenant.request(method, params, id);
}

function routeNotify(method: string, params: Json) {
	if (method === "thread/started") {
		// a helper's thread is its parent's agent's, for the questions it asks
		const parent = params?.thread?.parentThreadId;
		const owner = parent ? owners.get(String(parent)) : undefined;
		if (owner && params.thread.id && !owners.has(String(params.thread.id))) {
			owners.set(String(params.thread.id), owner);
			// and its agent is told, to show the helper
			owner.notified(method, params);
		}
		return;
	}
	if (params?.threadId) return void owners.get(String(params.threadId))?.notified(method, params);
	// what names no thread (the account's plan limits, say) is every agent's: they share one account
	for (const one of [...tenants]) one.notified(method, params);
}

/** The shared app-server, started when there is none. */
export function appServer(): Promise<Peer> {
	if (live?.alive()) return Promise.resolve(live);
	if (!starting) starting = boot().finally(() => (starting = null));
	return starting;
}

async function boot(): Promise<Peer> {
	const peer = open({ ...process.env }, routeRequest, routeNotify, (said) => {
		if (live !== peer) return;
		live = null;
		owners.clear();
		for (const one of [...tenants]) one.lost(said);
	});
	if (!exitHooked) {
		exitHooked = true;
		// however this process ends, its app-server does not stay behind
		process.once("exit", () => {
			if (live) quit(live);
		});
	}
	try {
		await peer.call("initialize", { clientInfo: { name: "zimmocanvas", title: "ZimmoCanvas", version: "0.1.0" }, capabilities: { experimentalApi: true } });
		peer.notify("initialized");
		// a root of the whole app-server; a narrator's or an assistant's thread turns these skills off (skillsOffOf)
		if (existsSync(SKILLS)) await peer.call("skills/extraRoots/set", { extraRoots: [SKILLS] }).catch(() => undefined);
	} catch (error) {
		quit(peer);
		throw error;
	}
	// every agent closed while it started
	if (!tenants.size) {
		quit(peer);
		throw new Error("Codex is no longer needed");
	}
	live = peer;
	return peer;
}

/** Ends the shared app-server now. */
function shutdown() {
	const peer = live;
	live = null;
	owners.clear();
	if (peer) quit(peer);
}

/** An agent closed: its threads are let go, and the app-server ends with the last agent. */
export function leave(tenant: Tenant, interrupt: { threadId: string; turnId: string } | null) {
	tenants.delete(tenant);
	const mine = [...owners].filter(([, one]) => one === tenant).map(([id]) => id);
	for (const id of mine) owners.delete(id);
	if (!tenants.size) return shutdown();
	const peer = live;
	if (!peer) return;
	// the others go on: this agent's turn is stopped, and its threads no longer followed, so Codex can unload them
	if (interrupt) peer.call("turn/interrupt", interrupt).catch(() => undefined);
	for (const id of mine) peer.call("thread/unsubscribe", { threadId: id }).catch(() => undefined);
}

/** Ends the app-server and forgets every agent: the process is ending (RuntimeModule.closeAll). */
export function closeAll() {
	tenants.clear();
	shutdown();
}

/** How many agents and threads this process follows, and its app-server's process id, for the checks. */
export function sharedState(): { agents: number; threads: number; pid: number | null } {
	return { agents: tenants.size, threads: owners.size, pid: live?.alive() ? (live.child.pid ?? null) : null };
}
