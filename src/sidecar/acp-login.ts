// Signing in to an ACP agent from ZimmoCanvas (spec 3.10), through the agent's own ACP terminal sign-in:
// `node main.ts login <runtime> <method> <folder>` asks the agent at initialize for its auth method of
// type "terminal" (acp.ts terminalAuthArgs), runs the agent's own command with the arguments that method
// names, and speaks the JSON lines of RuntimeModule.login (runtimes.ts) with the core:
//
//   login → { "type": "link", "url", "paste": true }   the sign-in page, from what the agent said
//   core  → { "type": "code", "code" }                 the code (or the whole address) the page ends on
//   login → { "type": "done", "method", "email"? } | { "type": "failed", "message" }
//
// Antigravity's ("terminal-login", `--login` after `agy acp …`) ends on a page of Google's own that shows
// the code (antigravity.google/oauth-callback), never on the server's localhost, so the browser may be on
// a phone. It signs in the server's one Antigravity login, which Antigravity keeps itself; nothing about
// it is moved or changed (Google's terms: unmodified, through its supported interfaces), so the folder
// the core gives is not used.
//
// Closing stdin cancels: the agent is stopped with it. Nothing of a token is read or said here.

import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import readline from "node:readline";
import type { AcpAgent, AcpLogin, Who } from "./acp-agents.ts";

/** How long the agent has to show its sign-in page. */
const LINK_WITHIN = 40_000;

/** Terminal output as its text: colours, cursor moves, title and link escapes (OSC 8) taken out. */
export function plainOf(text: string): string {
	return text
		.replace(/\u001B\][\s\S]*?(?:\u0007|\u001B\\)/g, "")
		.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "")
		.replace(/\u001B[@-Z\\-_]/g, "")
		.replace(/\r(?!\n)/g, "\n");
}

/** The sign-in page in what a CLI said: the latest whole address (one that ends before a space or line end), Google's own first. */
export function linkIn(said: string): string | undefined {
	const all = [...plainOf(said).matchAll(/https?:\/\/[^\s"'<>]+(?=\s)/g)].map((match) => match[0]);
	return all.findLast((one) => /^https:\/\/accounts\.google\.com\//.test(one)) ?? all.at(-1);
}

/** What went wrong, in the agent's last words: its prompts, addresses and blank lines left out. */
export function lastWords(said: string): string | undefined {
	const lines = plainOf(said)
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !/^https?:\/\//.test(line) && !/(paste|enter) the authori[sz]ation code|open this (link|url)|please visit the following url|retrying\.*$/i.test(line));
	return lines.at(-1)?.replace(/^Error:\s*/, "");
}

/** The environment a CLI runs in: this one, with the row's changes (undefined removes a variable). */
export function envWith(vars: Record<string, string | undefined>, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(base)) if (typeof value === "string") env[name] = value;
	for (const [name, value] of Object.entries(vars)) {
		if (value === undefined) delete env[name];
		else env[name] = value;
	}
	return env;
}

/** Runs the agent's sign-in on pipes, its output and errors read as one. */
function piped(command: string, args: string[]): ChildProcess {
	const child = spawn(command, args, { cwd: homedir(), stdio: ["pipe", "pipe", "pipe"], shell: /\.cmd$/i.test(command) });
	child.stdin?.on("error", () => undefined);
	return child;
}

export interface LoginDeps {
	/** The agent's program, installed first when it is not there yet. */
	program(): Promise<{ command: string; args: string[] }>;
	/** The arguments the agent's ACP auth method of type "terminal" names, asked of the agent itself. */
	terminalArgs(): Promise<string[]>;
	say?(line: object): void;
	exit?(code: number): void;
}

/** Runs one sign-in of an ACP agent through its own ACP terminal sign-in, saying each step, and ends the process when it is over. */
export async function acpLogin(agent: AcpAgent, method: string, _folder: string, deps: LoginDeps): Promise<void> {
	const say = deps.say ?? ((line: object) => process.stdout.write(`${JSON.stringify(line)}\n`));
	const exit = deps.exit ?? ((code: number) => process.exit(code));
	const login: AcpLogin | undefined = agent.logins?.find((one) => one.method === method) ?? (method ? undefined : agent.logins?.[0]);
	const over = (line: object): void => {
		say(line);
		setTimeout(() => exit(0), 50);
	};
	if (!login) return over({ type: "failed", message: `${agent.title} has no sign-in called "${method}". It offers: ${(agent.logins ?? []).map((one) => one.method).join(", ") || "none"}.` });
	let program: { command: string; args: string[] };
	let terminal: string[];
	try {
		program = await deps.program();
		terminal = await deps.terminalArgs();
	} catch (error) {
		return over({ type: "failed", message: `${agent.title} could not be made ready to sign in: ${(error as Error)?.message ?? error}` });
	}
	// the agent's own command, and what its terminal method adds: nothing else
	const child = piped(program.command, [...program.args, ...agent.args, ...terminal]);

	let said = "";
	let url: string | undefined;
	let ended = false;
	let exited = false;
	const timers: NodeJS.Timeout[] = [];
	const kill = (signal: NodeJS.Signals) => {
		try {
			child.kill(signal);
		} catch {}
	};
	const finish = (line: object) => {
		if (ended) return;
		ended = true;
		timers.forEach(clearTimeout);
		input.close();
		say(line);
		// the agent goes first; the process ends once it is gone, or a moment after it was killed outright
		if (exited) return void setTimeout(() => exit(0), 50);
		child.on("exit", () => setTimeout(() => exit(0), 50));
		kill("SIGTERM");
		timers.push(setTimeout(() => kill("SIGKILL"), 1000));
		setTimeout(() => exit(0), 2000).unref?.();
	};
	const heard = (data: Buffer) => {
		said = (said + data.toString()).slice(-64_000);
		const found = linkIn(said);
		if (found && !url) {
			url = found;
			say({ type: "link", url, paste: true });
		}
	};
	child.stdout?.on("data", heard);
	child.stderr?.on("data", heard);
	const onExit = (code: number | null) => {
		exited = true;
		if (ended) return;
		if (code === 0) return finish({ type: "done", method: login.method, ...(login.signedIn(plainOf(said)) ?? ({} as Who)) });
		const words = lastWords(said);
		finish({ type: "failed", message: !url ? `${agent.title}'s sign-in would not start${words ? `: ${words}` : "."}` : words ? `${agent.title}'s sign-in failed: ${words}` : `${agent.title}'s sign-in failed.` });
	};
	child.on("exit", onExit);
	child.on("error", (error) => {
		exited = true;
		finish({ type: "failed", message: `${agent.title}'s sign-in could not be started: ${error.message}` });
	});
	timers.push(setTimeout(() => !url && finish({ type: "failed", message: `${agent.title}'s sign-in would not start${lastWords(said) ? `: ${lastWords(said)}` : "."}` }), LINK_WITHIN));

	const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
	input.on("line", (text) => {
		try {
			const line = JSON.parse(text) as { type?: string; code?: string };
			// one line only: a code pasted with a line break in it would be taken as two answers
			const code = line.type === "code" ? String(line.code ?? "").trim().split(/\s+/)[0] : "";
			if (code && !ended) child.stdin?.write(`${code}\n`);
		} catch {
			// not a line of ours
		}
	});
	// the core went away, or cancelled: the sign-in stops with it
	input.on("close", () => finish({ type: "failed", message: "Cancelled" }));
	for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => finish({ type: "failed", message: "Cancelled" }));
}
