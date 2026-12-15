// @vitest-environment node

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type { Json } from "../contract.ts";
import { codexListed } from "./listing.ts";
import { deviceCodeOf, identityOf } from "./login.ts";
import { MAIN } from "./testing.ts";

// ---------------------------------------------------------------------------------------------
// Signing in with ChatGPT (device code)

const LOGIN_STAND_IN = fileURLToPath(new URL("../stand-ins/codex-login.mjs", import.meta.url));

test("the device code and its page are read from what `codex login --device-auth` prints, escapes and all", () => {
	const printed =
		"\nWelcome to Codex [v\u001b[90m0.177.4\u001b[0m]\n\u001b[90mOpenAI's command-line coding agent\u001b[0m\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n" +
		"1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n";
	expect(deviceCodeOf(printed)).toBeNull();
	const more = printed + "2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94m08VS-IOSRH\u001b[0m\n\n";
	expect(deviceCodeOf(more)).toEqual({ url: "https://auth.openai.com/codex/device", code: "08VS-IOSRH" });
});

test("who signed in comes from the id token's claims; a folder without one says nothing", () => {
	const folder = mkdtempSync(join(tmpdir(), "zc-codex-id-"));
	expect(identityOf(folder)).toEqual({});
	const claims = { email: "ada@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } };
	writeFileSync(join(folder, "auth.json"), JSON.stringify({ tokens: { id_token: `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s` } }));
	expect(identityOf(folder)).toEqual({ email: "ada@example.com", plan: "Plus" });
});

test("Codex offers a ChatGPT sign-in into a folder of the account's own, handed over as CODEX_HOME", async () => {
	const listed = await codexListed();
	expect(listed.auth).toEqual({ key: "OPENAI_API_KEY", keyTitle: "OpenAI API key", login: [{ method: "chatgpt", title: "ChatGPT subscription", sub: "Plus, Pro, Business or Enterprise, for Codex" }], folderEnv: ["CODEX_HOME"] });
});

/** Runs `main.ts login codex chatgpt <folder>` on the stand-in; the lines it said, once it ends. */
function loginRun(mode: string, folder: string, extra: Record<string, string> = {}) {
	const child = spawn(process.execPath, [MAIN, "login", "codex", "chatgpt", folder], { env: { ...process.env, ZIMMO_CODEX_BIN: LOGIN_STAND_IN, ZIMMO_STAND_IN_LOGIN: mode, OPENAI_API_KEY: "sk-other", ...extra }, stdio: ["pipe", "pipe", "pipe"] });
	const lines: Json[] = [];
	let buffer = "";
	child.stdout.on("data", (data: Buffer) => {
		buffer += data.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part.trim()) lines.push(JSON.parse(part));
	});
	const ended = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
	return { child, lines, ended };
}

test("a sign-in says the page and the code, then who signed in, with the sign-in kept in the account's folder", async () => {
	const folder = join(mkdtempSync(join(tmpdir(), "zc-codex-login-")), "account");
	const run = loginRun("ok", folder);
	expect(await run.ended).toBe(0);
	expect(run.lines).toEqual([
		{ type: "link", url: "https://auth.openai.com/codex/device", code: "ABCD-12345", paste: false },
		{ type: "done", method: "chatgpt", email: "ada@example.com", plan: "Pro", kind: "subscription" },
	]);
	expect(readFileSync(join(folder, "config.toml"), "utf8")).toContain('cli_auth_credentials_store = "file"');
	expect(existsSync(join(folder, "auth.json"))).toBe(true);
}, 15_000);

test("a sign-in Codex gives up on fails in words a person can act on", async () => {
	const run = loginRun("fail", mkdtempSync(join(tmpdir(), "zc-codex-login-")));
	expect(await run.ended).toBe(0);
	expect(run.lines[0].type).toBe("link");
	expect(run.lines[1].type).toBe("failed");
	expect(run.lines[1].message).toMatch(/device code expired.*Try again/);
}, 15_000);

test("closing stdin cancels the sign-in and ends Codex with it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "zc-codex-login-"));
	const pidFile = join(dir, "pid");
	const run = loginRun("hang", join(dir, "account"), { ZIMMO_STAND_IN_PID: pidFile });
	while (!run.lines.length) await new Promise((resolve) => setTimeout(resolve, 50));
	expect(run.lines[0]).toMatchObject({ type: "link", code: "ABCD-12345", paste: false });
	run.child.stdin.end();
	await run.ended;
	expect(run.lines.at(-1)).toEqual({ type: "failed", message: "Cancelled" });
	const pid = Number(readFileSync(pidFile, "utf8"));
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(() => process.kill(pid, 0)).toThrow();
}, 15_000);

test("an unknown sign-in method is refused", async () => {
	const child = spawn(process.execPath, [MAIN, "login", "codex", "sso", "/tmp/nowhere-zc"], { env: { ...process.env, ZIMMO_CODEX_BIN: LOGIN_STAND_IN }, stdio: ["pipe", "pipe", "pipe"] });
	let out = "";
	child.stdout.on("data", (data: Buffer) => (out += data.toString()));
	await new Promise((resolve) => child.on("exit", resolve));
	expect(JSON.parse(out.trim())).toMatchObject({ type: "failed" });
});
