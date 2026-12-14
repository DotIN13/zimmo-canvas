// Signing in to Claude (spec 3.10): `node main.ts login <method> <folder>` runs Claude Code's own
// `claude auth login` into a new, empty account folder and speaks JSON lines with the core:
//
//   login → { "type": "link", "url" }              the sign-in page to open
//   core  → { "type": "code", "code" }             the code the browser showed at the end
//   login → { "type": "done", "email", "org", "plan", "kind" } | { "type": "failed", "message" }
//
// The method is a Claude subscription (`--claudeai`) or an Anthropic Console account (`--console`).
// A sign-in finished in the browser alone is caught by asking `claude auth status` every few
// seconds: the folder is new, so credentials there can only be this sign-in's. ZimmoCanvas keeps no
// tokens: Claude writes its credentials into the folder.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import readline from "node:readline";
import { folderOf } from "./installs.ts";

export type Method = "subscription" | "api";
const FLAGS: Record<Method, string> = { subscription: "--claudeai", api: "--console" };

/** A terminal line as its text: links come inside OSC-8 escapes, with the address written twice. */
export function plain(text: string): string {
	return text.replace(/\u001B\][\s\S]*?(?:\u0007|\u001B\\)/g, "").replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/** The first web address in some terminal output. */
export function firstUrl(text: string): string | undefined {
	return /https?:\/\/\S+/.exec(plain(text))?.[0];
}

/** Claude Code to run: the one that comes with the Agent SDK ZimmoCanvas installed for itself (the same
 *  program its agents run), else one on the PATH. */
export function claudeBinary(): string | undefined {
	const override = process.env.ZIMMO_CLAUDE_BINARY;
	if (override) return existsSync(override) ? override : undefined;
	// the SDK's program for this system is in a package of its own beside it: claude-agent-sdk-<platform>-<arch>
	try {
		const scope = join(folderOf("claude"), "node_modules", "@anthropic-ai");
		for (const entry of readdirSync(scope, { withFileTypes: true })) {
			if (!entry.isDirectory() || !entry.name.startsWith(`claude-agent-sdk-${process.platform}-`)) continue;
			const candidate = join(scope, entry.name, process.platform === "win32" ? "claude.exe" : "claude");
			if (existsSync(candidate)) return candidate;
		}
	} catch {
		// not installed yet
	}
	// on Windows the binary is claude.exe, with claude.cmd for a copy npm installed
	const names = process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"];
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		for (const name of names) {
			const candidate = dir && join(dir, name);
			if (candidate && existsSync(candidate)) return candidate;
		}
	}
	return undefined;
}

/** Runs Claude Code: a Windows .cmd launcher only runs through the shell, which Node asks for by name. */
function run(binary: string, args: string[], options: Parameters<typeof spawn>[2]): ChildProcess {
	return spawn(binary, args, { ...options, ...(/\.cmd$/i.test(binary) ? { shell: true } : {}) });
}

/** Claude's environment for one account folder: where it reads from, and what names its keychain entry. */
const accountEnv = (folder: string) => ({ ...process.env, CLAUDE_CONFIG_DIR: folder, CLAUDE_SECURESTORAGE_CONFIG_DIR: folder });

/** Who a folder is signed in as, from `claude auth status`; null when it is not signed in. */
export async function identity(binary: string, folder: string): Promise<{ email?: string; org?: string; plan?: string; kind?: Method } | null> {
	const out = await new Promise<string>((resolve) => {
		const child = run(binary, ["auth", "status"], { stdio: ["ignore", "pipe", "ignore"], env: accountEnv(folder) });
		let said = "";
		child.stdout?.on("data", (data: Buffer) => (said += data.toString()));
		const timer = setTimeout(() => child.kill(), 30_000);
		child.on("exit", () => (clearTimeout(timer), resolve(said)));
		child.on("error", () => (clearTimeout(timer), resolve("")));
	});
	try {
		const data = JSON.parse(out) as { loggedIn?: boolean; email?: string; orgName?: string; subscriptionType?: string; authMethod?: string };
		if (data.loggedIn !== true) return null;
		return {
			...(data.email ? { email: data.email } : {}),
			...(data.orgName ? { org: data.orgName } : {}),
			...(data.subscriptionType ? { plan: data.subscriptionType } : {}),
			...(data.authMethod === "claude.ai" ? { kind: "subscription" as const } : /api|console/i.test(data.authMethod ?? "") ? { kind: "api" as const } : {}),
		};
	} catch {
		return null;
	}
}

/** Runs one sign-in to its end, saying each step on stdout. */
export async function login(method: Method, folder: string, say: (line: object) => void = (line) => process.stdout.write(`${JSON.stringify(line)}\n`)): Promise<void> {
	const binary = claudeBinary();
	if (!binary) return say({ type: "failed", message: "Claude Code is not installed on the server. Install it, or run npm install in the ZimmoCanvas folder." });
	const child: ChildProcess = run(binary, ["auth", "login", FLAGS[method] ?? FLAGS.subscription], { stdio: ["pipe", "pipe", "pipe"], env: accountEnv(folder) });
	let url: string | undefined;
	let last = "";
	let stderr = "";
	let ended = false;
	const finish = (line: object) => {
		if (ended) return;
		ended = true;
		clearInterval(poll);
		child.kill();
		say(line);
		setTimeout(() => process.exit(0), 50);
	};
	const done = async () => finish({ type: "done", method, ...((await identity(binary, folder)) ?? {}) });
	child.stdout?.on("data", (data: Buffer) => {
		for (const raw of plain(data.toString()).split(/\r?\n/)) {
			const link = firstUrl(raw);
			if (link && !url) {
				url = link;
				say({ type: "link", url });
			} else if (raw.trim() && !/paste code/i.test(raw)) last = raw.trim();
		}
	});
	child.stderr?.on("data", (data: Buffer) => (stderr += data.toString()));
	child.on("error", (error) => finish({ type: "failed", message: `Claude Code could not be started: ${error.message}` }));
	child.on("exit", (code) => {
		if (ended) return;
		if (code === 0) return void done();
		finish({ type: "failed", message: plain(stderr).trim().split(/\r?\n/).at(-1) || last || "Claude's sign-in failed." });
	});
	// the browser may finish it alone: the folder is new, so being signed in there means this sign-in
	const poll = setInterval(() => {
		if (url && !ended) void identity(binary, folder).then((who) => who && !ended && finish({ type: "done", method, ...who }));
	}, 2500);
	setTimeout(() => !url && finish({ type: "failed", message: last || "Claude's sign-in would not start." }), 25_000);
	const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
	input.on("line", (text) => {
		try {
			const said = JSON.parse(text) as { type?: string; code?: string };
			if (said.type === "code" && said.code?.trim()) child.stdin?.write(`${said.code.trim()}\n`);
		} catch {
			// not a line of ours
		}
	});
	// the core went away, or cancelled: the sign-in stops with it
	input.on("close", () => finish({ type: "failed", message: "Cancelled" }));
}
