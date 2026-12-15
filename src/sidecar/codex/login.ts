// Signing in with ChatGPT: `codex login --device-auth` into the account's own folder (spec 3.10). Codex
// keeps its sign-in there; ZimmoCanvas reads only who signed in.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import readline from "node:readline";
import type { Json } from "../contract.ts";
import { binOf } from "../installs.ts";
import { plainOf } from "../terminal.ts";
import { INSTALL } from "./app-server.ts";
import { KEY } from "./options.ts";

/** The sign-ins ZimmoCanvas can run for Codex. */
export const LOGINS = [{ method: "chatgpt", title: "ChatGPT subscription", sub: "Plus, Pro, Business or Enterprise, for Codex" }];

/** The variables that point Codex at an account's folder: Codex keeps its sign-in and its config.toml in CODEX_HOME. */
export const FOLDER_ENV = ["CODEX_HOME"];

/** How long a device code lasts (Codex says 15 minutes), with a little to spare. */
const DEVICE_CODE_LIFE = 16 * 60_000;

/**
 * The page and the one-time code in what `codex login --device-auth` printed so far:
 *   1. Open this link in your browser and sign in to your account
 *      https://auth.openai.com/codex/device
 *   2. Enter this one-time code (expires in 15 minutes)
 *      08VS-IOSRH
 */
export function deviceCodeOf(output: string): { url: string; code: string } | null {
	const text = plainOf(output);
	const url = /https?:\/\/\S+/.exec(text)?.[0];
	if (!url) return null;
	// the code is on the line after "one-time code", or failing that the first word shaped like one
	const after = /one-time code[^\n]*\n\s*([A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+)/i.exec(text)?.[1] ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/.exec(text.slice(text.indexOf(url) + url.length))?.[1];
	return after ? { url, code: after } : null;
}

/** Who signed in, from the id token Codex wrote to the folder's auth.json: its claims only, never a token. */
export function identityOf(folder: string): { email?: string; plan?: string } {
	try {
		const auth = JSON.parse(readFileSync(join(folder, "auth.json"), "utf8")) as Json;
		const token = String(auth?.tokens?.id_token ?? "");
		const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Json;
		const plan = String(claims?.["https://api.openai.com/auth"]?.chatgpt_plan_type ?? "");
		return {
			...(typeof claims?.email === "string" && claims.email ? { email: claims.email } : {}),
			...(plan ? { plan: plan[0]!.toUpperCase() + plan.slice(1) } : {}),
		};
	} catch {
		return {};
	}
}

/** The Codex program to run with some arguments: the stand-in when asked, else the one ZimmoCanvas installed. */
function cliOf(args: string[]): { command: string; args: string[] } | null {
	const standIn = process.env.ZIMMO_CODEX_BIN;
	if (standIn) return /\.(m?js)$/.test(standIn) ? { command: process.execPath, args: [standIn, ...args] } : { command: standIn, args };
	const bin = binOf("codex", INSTALL);
	return bin ? { command: bin, args } : null;
}

/** Codex's environment for one account folder. */
const homeEnv = (folder: string): NodeJS.ProcessEnv => {
	const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: folder };
	// a key in the environment is another account's, not this sign-in's
	delete env[KEY];
	return env;
};

/** Whether Codex says the folder is signed in (`codex login status` ends 0). */
export function signedIn(folder: string): Promise<boolean> {
	const cli = cliOf(["login", "status"]);
	if (!cli) return Promise.resolve(false);
	return new Promise((resolve) => {
		const child = spawn(cli.command, cli.args, { env: homeEnv(folder), stdio: "ignore", shell: process.platform === "win32" && cli.command.endsWith(".cmd") });
		const timer = setTimeout(() => child.kill(), 20_000);
		child.on("exit", (code) => (clearTimeout(timer), resolve(code === 0)));
		child.on("error", () => (clearTimeout(timer), resolve(false)));
	});
}

/** Runs one ChatGPT sign-in into `folder` to its end, saying each step as a JSON line (RuntimeModule.login). */
export async function codexLogin(
	method: string,
	folder: string,
	say: (line: object) => void = (line) => process.stdout.write(`${JSON.stringify(line)}\n`),
	exit: () => void = () => setTimeout(() => process.exit(0), 50),
	life: number = DEVICE_CODE_LIFE,
): Promise<void> {
	let ended = false;
	let child: ChildProcess | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
	const finish = (line: object) => {
		if (ended) return;
		ended = true;
		clearTimeout(timer);
		input.close();
		stop(child);
		say(line);
		exit();
	};
	if (method !== "chatgpt") return finish({ type: "failed", message: `Codex has no sign-in called "${method}". Sign in with ChatGPT, or add an OpenAI API key.` });
	if (!folder) return finish({ type: "failed", message: "No folder was given for the account." });
	const cli = cliOf(["login", "--device-auth"]);
	if (!cli) return finish({ type: "failed", message: "Codex is not installed yet. Start a Codex agent once so ZimmoCanvas installs it, or run `node src/sidecar/main.ts install codex` in the ZimmoCanvas folder." });
	try {
		mkdirSync(folder, { recursive: true });
		// the sign-in goes in the folder's auth.json, never the system keychain, so the folder is the whole account
		const config = join(folder, "config.toml");
		if (!existsSync(config)) writeFileSync(config, 'cli_auth_credentials_store = "file"\n');
	} catch (error) {
		return finish({ type: "failed", message: `The account's folder could not be made: ${(error as Error).message}` });
	}
	// its own process group, so a cancel takes the native program along with the launcher
	const spawned = spawn(cli.command, cli.args, { env: homeEnv(folder), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", shell: process.platform === "win32" && cli.command.endsWith(".cmd") });
	child = spawned;
	let output = "";
	let stderr = "";
	let linked = false;
	spawned.stdout?.on("data", (data: Buffer) => {
		output += data.toString();
		const found = !linked && deviceCodeOf(output);
		if (found) {
			linked = true;
			say({ type: "link", url: found.url, code: found.code, paste: false });
		}
	});
	spawned.stderr?.on("data", (data: Buffer) => (stderr = (stderr + data.toString()).slice(-4000)));
	spawned.on("error", (error) => finish({ type: "failed", message: `Codex could not be started: ${error.message}` }));
	spawned.on("exit", (code) => {
		child = null;
		if (ended) return;
		if (code !== 0) {
			// Codex says what went wrong on stderr; its stdout is the instructions, which would mislead here
			const said = plainOf(stderr).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1);
			return finish({ type: "failed", message: linked ? `The ChatGPT sign-in did not finish${said ? `: ${said}` : ""}. Try again, and enter the code within 15 minutes.` : `Codex's sign-in would not start${said ? `: ${said}` : ""}.` });
		}
		void signedIn(folder).then((yes) =>
			finish(yes ? { type: "done", method, ...identityOf(folder), kind: "subscription" } : { type: "failed", message: "Codex finished, but the account is not signed in. Try again." }),
		);
	});
	timer = setTimeout(() => finish({ type: "failed", message: linked ? "The code expired before it was entered. Try again, and enter the code within 15 minutes." : "Codex's sign-in would not start. Check the server can reach auth.openai.com." }), life);
	// a code that does not show soon means Codex is stuck before it reached OpenAI
	setTimeout(() => !linked && finish({ type: "failed", message: "Codex's sign-in would not start. Check the server can reach auth.openai.com." }), Math.min(30_000, life)).unref();
	// nothing comes back by hand with a device code; the core closing its end is a cancel
	input.on("close", () => finish({ type: "failed", message: "Cancelled" }));
}

/** Ends a sign-in's Codex, launcher and native program both. */
function stop(child: ChildProcess | null) {
	if (!child || child.exitCode !== null || child.pid === undefined) return;
	try {
		if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
		else child.kill();
	} catch {
		try {
			child.kill();
		} catch {}
	}
}
