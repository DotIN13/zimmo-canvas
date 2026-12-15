// A stand-in for Antigravity's sign-in, for the checks (acp/acp.test.ts): it signs in the way the real one
// does, with no Google. Started as `acp` without `--login` it is Antigravity's ACP server, as far as
// initialize: it names its auth methods, the terminal one among them only to a client that says it can
// run one, as the real `agy acp` (1.5.29) does. With `--login` it is that terminal sign-in: it shows
// Google's page, reads the code on a pipe, says who signed in and ends (the real one keeps its sign-in
// itself).
//
// The code "good" signs in as ada@example.com; any other is refused, and it ends with 1. Its process id
// is written to ACP_LOGIN_PIDFILE, and what it was started with (terminal or not, arguments, working
// folder, a few variables) to ACP_LOGIN_LOG, when they are set.

import { writeFileSync } from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);

if (!args.includes("--login")) {
	readline.createInterface({ input: process.stdin }).on("line", (line) => {
		const asked = JSON.parse(line);
		if (asked.method !== "initialize") return;
		const terminal = asked.params?.clientCapabilities?.auth?.terminal === true;
		const authMethods = [
			{ id: "oauth-personal", name: "Continue with Google" },
			{ id: "gemini-api-key", name: "Gemini API key" },
			...(terminal ? [{ id: "terminal-login", name: "Log in from the terminal", type: "terminal", args: ["--login"] }] : []),
		];
		process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: asked.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods } })}\n`);
	});
} else {
	if (process.env.ACP_LOGIN_PIDFILE) writeFileSync(process.env.ACP_LOGIN_PIDFILE, String(process.pid));
	if (process.env.ACP_LOGIN_LOG) {
		const names = ["AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "GEMINI_API_KEY"];
		writeFileSync(process.env.ACP_LOGIN_LOG, JSON.stringify({ tty: !!process.stdin.isTTY, args, cwd: process.cwd(), env: Object.fromEntries(names.map((name) => [name, process.env[name] ?? null])) }));
	}
	const link = "https://accounts.google.com/o/oauth2/auth?client_id=stand-in&state=s1&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback";
	process.stdout.write(`Open this link in a browser to log in with Google:\n\n  \u001B[4m${link}\u001B[0m\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`);
	const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
	input.on("line", (line) => {
		if (line.trim() !== "good") {
			process.stderr.write('Error: oauth2: "invalid_grant" "Bad Request"\n');
			process.exit(1);
		}
		process.stdout.write("Logged in as ada@example.com.\n");
		process.exit(0);
	});
	input.on("close", () => {
		process.stderr.write("Error: login cancelled: no authorization code was entered\n");
		process.exit(1);
	});
}
