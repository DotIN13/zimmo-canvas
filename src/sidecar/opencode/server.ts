// The OpenCode server every agent of the process shares: started on first need under a watchdog, asked
// over HTTP, its one event stream handed to the agent whose session each event names, and ended with the
// last agent.

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../contract.ts";
import { binOf, folderOf, type Install } from "../installs.ts";
import type { Rules } from "../sandbox.ts";
import { takeEvents } from "./events.ts";
import { confinedCommand, keepOf, UNCONFINED } from "./sandbox.ts";
import { serverConfigOf } from "./setup.ts";

/** What ZimmoCanvas installs for it: the OpenCode 2 program, whose package brings the build for this system. */
export const INSTALL: Install = { npm: ["@opencode/cli"], bin: "opencode" };

/**
 * The watchdog OpenCode's server runs under on macOS and Linux (`sh -c WATCHDOG_SH name program args…`),
 * started as the leader of a process group of its own. It runs the server, and holds its own input, a pipe
 * from the sidecar: when that closes (the sidecar ended the server, or the sidecar is gone, however it went,
 * and the system closed its end) it asks the server to stop and, five seconds later at most, stops all that
 * is left of the group, so neither the server nor anything it started outlives the sidecar. When the server
 * ends by itself, the watchdog ends what it left behind and goes too, with the server's code.
 */
const WATCHDOG_SH = [
	"exec 3<&0",
	'"$@" </dev/null 3<&- &',
	"server=$!",
	"(",
	"\twhile read -r _ <&3; do :; done",
	'\tkill -TERM "$server" 2>/dev/null',
	"\ti=0",
	'\twhile kill -0 "$server" 2>/dev/null && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done',
	"\tkill -KILL -$$ 2>/dev/null",
	") &",
	'wait "$server"',
	"code=$?",
	"trap '' TERM",
	"kill -TERM -$$ 2>/dev/null",
	'exit "$code"',
].join("\n");

/**
 * The same on Windows, where there is no sh nor process groups to signal: a small Node program
 * (`node -e WATCHDOG_JS program args…`) that runs the server and, when its input closes, ends the
 * server's whole tree of processes with taskkill.
 */
const WATCHDOG_JS = [
	'const { spawn, execFile } = require("node:child_process");',
	"const [program, ...args] = process.argv.slice(1);",
	'const server = spawn(program, args, { stdio: ["ignore", "inherit", "inherit"], shell: /\\.(cmd|bat)$/i.test(program), windowsHide: true });',
	"let ending = false;",
	"const end = () => {",
	"\tif (ending) return;",
	"\tending = true;",
	'\texecFile("taskkill", ["/pid", String(server.pid), "/T", "/F"], () => process.exit(0));',
	"\tsetTimeout(() => process.exit(0), 5000).unref();",
	"};",
	'process.stdin.on("end", end);',
	'process.stdin.on("error", end);',
	"process.stdin.resume();",
	'server.on("exit", (code) => { if (!ending) process.exit(code ?? 1); });',
	'server.on("error", (error) => { console.error(error.message); process.exit(1); });',
].join("\n");

/** The program to run as OpenCode: the suite's stand-in when one is named, else the one ZimmoCanvas installed. */
function programOf(): string {
	const program = process.env.ZIMMO_OPENCODE_BIN ?? binOf("opencode", INSTALL);
	if (!program) throw new Error("OpenCode is not installed yet. ZimmoCanvas installs it on first use: try again in a moment, or install it from Settings, under Agents.");
	return program;
}

/**
 * Runs OpenCode's server under its watchdog in `cwd` and waits for the address it listens on. `wrap` puts the
 * server's command inside the system's sandbox; the watchdog stays outside it, so it can always end the server.
 */
async function launch(cwd: string, env: Record<string, string | undefined>, program: string, wrap?: (command: string[]) => string[]): Promise<{ url: string; child: ChildProcess }> {
	const args = ["serve", "--hostname", "127.0.0.1", "--port", "0"];
	const plain = /\.(m?js|ts)$/.test(program) ? [process.execPath, program, ...args] : [program, ...args];
	const command = wrap ? wrap(plain) : plain;
	const child = process.platform === "win32"
		? spawn(process.execPath, ["--input-type=commonjs", "-e", WATCHDOG_JS, ...command], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
		: spawn("/bin/sh", ["-c", WATCHDOG_SH, "opencode-watchdog", ...command], { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
	// nothing is ever written to the watchdog: its input is only held open, and may break when it is gone
	child.stdin?.on("error", () => undefined);
	let said = "";
	child.stderr?.on("data", (data: Buffer) => {
		said = (said + data.toString()).slice(-4000);
		process.stderr.write(data);
	});
	return await new Promise((done, fail) => {
		const timer = setTimeout(() => {
			child.stdin?.end();
			fail(new Error("OpenCode's server did not start within 30 seconds"));
		}, 30_000);
		let out = "";
		const heard = (data: Buffer) => {
			out += data.toString();
			const found = /listening on (https?:\/\/[^\s]+)/.exec(out);
			if (!found) return;
			clearTimeout(timer);
			child.stdout?.off("data", heard);
			// what it says later is not ours to read, but must not fill the pipe
			child.stdout?.resume();
			child.off("exit", early);
			done({ url: found[1]!.replace(/\/$/, ""), child });
		};
		const early = (code: number | null) => {
			clearTimeout(timer);
			fail(new Error(`OpenCode's server stopped as it started (${code}): ${said.trim().split("\n").at(-1) ?? ""}`));
		};
		child.stdout?.on("data", heard);
		child.on("exit", early);
		child.on("error", (error) => {
			clearTimeout(timer);
			fail(new Error(`OpenCode could not be started: ${error.message}`));
		});
	});
}

/** The running server: where it listens, its password, its watchdog, and the following of its events. */
export interface Server {
	base: string;
	auth: string;
	child: ChildProcess;
	listening: AbortController;
	stopping: boolean;
	/** The sandbox rules it runs under, as text; empty when it runs unconfined. */
	rules: string;
}

/** One agent as the shared server knows it. */
export interface Member {
	/** Its working folder, where its MCP servers are added. */
	cwd: string;
	/** An event of one of its sessions, taken in order. */
	take(event: Json): void;
	/** The server went away under it. */
	lost(code: number | null): void;
	/** Lays its rules on its session and its helpers' again: the servers added in its folder changed. */
	refresh(): Promise<void>;
}

/** What the agents of this process share: the server (started on first need), its agents, whose each session is, and the person's servers added. */
export const hub = {
	server: null as Promise<Server> | null,
	live: null as Server | null,
	members: new Set<Member>(),
	owners: new Map<string, Member>(),
	/** The person's own MCP servers added to the server, by folder and name, with the agents that have them. */
	servers: new Map<string, Map<string, Set<Member>>>(),
};

/** The query that names the folder a call is about. */
export const at = (cwd: string) => `location%5Bdirectory%5D=${encodeURIComponent(cwd)}`;

/** One call to the server's HTTP API: its answer, or an error with OpenCode's message and the status. */
export async function request(server: Server, method: string, path: string, body?: Json): Promise<Json> {
	const answer = await fetch(`${server.base}${path}`, {
		method,
		headers: { authorization: server.auth, ...(body === undefined ? {} : { "content-type": "application/json" }) },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await answer.text();
	let said: Json = null;
	try {
		said = text ? JSON.parse(text) : null;
	} catch {
		said = text;
	}
	if (!answer.ok) {
		const error = new Error(typeof said === "object" && said?.message ? String(said.message) : `OpenCode answered ${answer.status} to ${method} ${path}`) as Error & { status?: number };
		error.status = answer.status;
		throw error;
	}
	return said;
}

/** The shared server, started in `cwd` (under the sandbox's rules, when given) when none runs. */
export function serverFor(cwd: string, rules: Rules | null): Promise<Server> {
	if (!hub.server) {
		const starting = startServer(cwd, rules);
		hub.server = starting;
		starting.catch(() => {
			if (hub.server === starting) hub.server = null;
		});
	}
	return hub.server;
}

async function startServer(cwd: string, rules: Rules | null): Promise<Server> {
	const password = randomBytes(24).toString("hex");
	const db = process.env.OPENCODE_DB || join(folderOf("opencode"), "opencode.db");
	mkdirSync(join(db, ".."), { recursive: true });
	const program = programOf();
	let wrap: ((command: string[]) => string[]) | undefined;
	if (rules) {
		const keep = keepOf(program, db);
		// made here, outside the sandbox, which lets OpenCode write inside its folders but not make their parents
		for (const folder of keep.state) mkdirSync(folder, { recursive: true });
		wrap = (command) => {
			const inside = confinedCommand(command, rules, keep);
			if (!inside) throw new Error(UNCONFINED);
			return inside;
		};
	}
	const launched = await launch(cwd, {
		...process.env,
		OPENCODE_SERVER_PASSWORD: password,
		OPENCODE_CONFIG_CONTENT: JSON.stringify(serverConfigOf()),
		// ZimmoCanvas keeps OpenCode up to date itself (installs.ts)
		OPENCODE_DISABLE_AUTOUPDATE: "1",
		// the agents' sessions in a database of ZimmoCanvas's own, so the person's OpenCode (often still 1.x on
		// the same file) is never migrated under them; their providers still come in from OpenCode's auth.json
		OPENCODE_DB: db,
	}, program, wrap);
	const server: Server = { base: launched.url, auth: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, child: launched.child, listening: new AbortController(), stopping: false, rules: rules ? JSON.stringify(rules) : "" };
	hub.live = server;
	launched.child.on("exit", (code) => {
		server.listening.abort();
		if (hub.live !== server) return;
		hub.live = null;
		hub.server = null;
		hub.owners.clear();
		hub.servers.clear();
		// the server went away under its agents: their turns fail, and each starts it again when it next needs it
		if (!server.stopping) for (const member of [...hub.members]) member.lost(code);
	});
	// follow the events before anything can happen in a session
	await new Promise<void>((ready) => void follow(server, ready));
	return server;
}

/** Ends the shared server: its watchdog's input closes, and the watchdog ends it. */
export function stopServer() {
	const live = hub.live;
	const pending = hub.server;
	hub.live = null;
	hub.server = null;
	hub.owners.clear();
	hub.servers.clear();
	const end = (server: Server) => {
		server.stopping = true;
		server.listening.abort();
		try {
			server.child.stdin?.end();
		} catch {}
	};
	if (live) end(live);
	// one still starting is ended once it is up
	else pending?.then(end, () => undefined);
}

/** Follows the server's event stream while it runs, coming back when it drops; each event goes to the agent whose session it names. */
async function follow(server: Server, ready: () => void) {
	let first = true;
	const once = () => {
		if (first) ready();
		first = false;
	};
	while (!server.listening.signal.aborted) {
		try {
			const answer = await fetch(`${server.base}/api/event`, { headers: { authorization: server.auth, accept: "text/event-stream" }, signal: server.listening.signal });
			if (!answer.ok || !answer.body) throw new Error(`OpenCode's event stream answered ${answer.status}`);
			once();
			const reader = answer.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				const taken = takeEvents(buffer + decoder.decode(value, { stream: true }));
				buffer = taken.rest;
				for (const one of taken.events) route(one);
			}
		} catch (error) {
			if (server.listening.signal.aborted) return;
			console.error(`OpenCode's event stream dropped: ${(error as Error)?.message ?? error}`);
		}
		once();
		if (!server.listening.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 500));
	}
}

/** The session an event is about: most name it, a form names it inside, a background job names the session that started it. */
export function sessionOf(data: Json): string {
	return String(data?.sessionID ?? data?.form?.sessionID ?? data?.info?.sessionID ?? "");
}

/** An event to the agent whose session it is about; a helper session started by an agent's session is that agent's too. */
function route(event: Json, owners: Map<string, Member> = hub.owners) {
	const data = event?.data ?? {};
	const from = sessionOf(data);
	if (!from) return;
	if (event.type === "session.created" && data.parentID) {
		const parent = owners.get(String(data.parentID));
		if (parent) owners.set(from, parent);
	}
	owners.get(from)?.take(event);
}

/** Adds an agent's MCP servers to the server, in its folder: its own deck server, and the person's it has. */
export async function addServers(server: Server, member: Member, servers: Record<string, Json>, own: string) {
	let added = false;
	for (const [name, config] of Object.entries(servers)) {
		const path = `/api/experimental/mcp/${encodeURIComponent(name)}?${at(member.cwd)}`;
		if (name === own) {
			await request(server, "PUT", path, { config });
			continue;
		}
		try {
			await request(server, "PUT", path, { config });
		} catch (error) {
			// one of the person's servers OpenCode does not take is left out, rather than the agent
			console.error(`OpenCode did not take the MCP server ${name}: ${(error as Error)?.message ?? error}`);
			continue;
		}
		const here = hub.servers.get(member.cwd) ?? new Map<string, Set<Member>>();
		hub.servers.set(member.cwd, here);
		if (!here.has(name)) {
			here.set(name, new Set());
			added = true;
		}
		here.get(name)!.add(member);
	}
	// the other agents in the folder deny a server of the person's they were not given
	if (added) for (const other of hub.members) if (other !== member && other.cwd === member.cwd) other.refresh().catch((error) => console.error(error));
}

/** The person's servers added in an agent's folder that it was not given. */
export function othersServers(member: Member): string[] {
	return [...(hub.servers.get(member.cwd) ?? new Map<string, Set<Member>>())].filter(([, users]) => !users.has(member)).map(([name]) => name);
}

/** An agent leaves: its sessions go, its servers are taken off when no other agent has them, and the server ends with the last agent. */
export function leave(member: Member, server: Server | null, own: string) {
	hub.members.delete(member);
	for (const [id, owner] of hub.owners) if (owner === member) hub.owners.delete(id);
	if (!hub.members.size) return stopServer();
	if (!server || server !== hub.live) return;
	const gone = own ? [own] : [];
	const here = hub.servers.get(member.cwd);
	for (const [name, users] of here ?? []) {
		if (users.delete(member) && !users.size) {
			here!.delete(name);
			gone.push(name);
		}
	}
	for (const name of gone) request(server, "DELETE", `/api/experimental/mcp/${encodeURIComponent(name)}?${at(member.cwd)}`).catch(() => undefined);
}
